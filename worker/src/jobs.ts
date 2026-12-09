import type { NormalizedJob } from "./types.js";
import { CATEGORIES_VERSION } from "./categories.js";

export interface PersistResult {
  seen: number;
  newCount: number;
  updated: number;
  newJobs: NormalizedJob[];
}

// The single place that decides what goes into jobs.categories.
export function categoriesValue(job: NormalizedJob): string {
  return JSON.stringify(job.categories);
}

// Upsert by (board, job_id). Two-key scheme (DESIGN.md §4): the list-level
// hash is stored now; a changed hash bumps url; descriptions re-hash in Step 3.
export async function persistJob(
  db: D1Database,
  job: NormalizedJob,
  nowSec: number,
  result: { seen: number; newCount: number; updated: number }
): Promise<boolean> {
  const existing = await db
    .prepare("SELECT repost_hash FROM jobs WHERE board = ? AND job_id = ?")
    .bind(job.board, job.jobId)
    .first<{ repost_hash: string }>();

  if (existing) {
    const hashChanged = existing.repost_hash !== job.repostHash;
    await db
      .prepare(
        `UPDATE jobs SET last_seen = ?, url = ?, title = ?, country = ?, city = ?,
         tier = ?, level = ?, categories = ?, categories_version = ?, repost_hash = ? WHERE board = ? AND job_id = ?`
      )
      .bind(
        nowSec, job.url, job.title, job.country, job.city, job.tier, job.level,
        JSON.stringify(job.categories), CATEGORIES_VERSION, job.repostHash, job.board, job.jobId
      )
      .run();
    result.seen += 1;
    if (hashChanged) result.updated += 1;
    return false;
  } else {
    await db
      .prepare(
        `INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url,
         country, city, tier, level, categories, categories_version, title, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        job.board, job.jobId, nowSec, nowSec, job.repostHash, job.url,
        job.country, job.city, job.tier, job.level, JSON.stringify(job.categories), CATEGORIES_VERSION, job.title,
        job.publishedAt ?? null
      )
      .run();
    result.seen += 1;
    result.newCount += 1;
    return true;
  }
}

export interface JobKey {
  uid: string;
  repost_hash: string;
}

// Resolve a client-supplied job key to the job's stable uid (board|job_id).
// Accepts the uid itself or, for backward compatibility (old links, old UI),
// a repost_hash; a hash shared by several postings resolves to the one seen
// most recently.
export async function resolveJobKey(db: D1Database, key: string): Promise<JobKey | null> {
  if (!key) return null;
  const byUid = await db
    .prepare("SELECT uid, repost_hash FROM jobs WHERE uid = ?")
    .bind(key)
    .first<JobKey>();
  if (byUid) return byUid;
  return db
    .prepare("SELECT uid, repost_hash FROM jobs WHERE repost_hash = ? ORDER BY last_seen DESC, uid LIMIT 1")
    .bind(key)
    .first<JobKey>();
}

// D1 caps bound parameters per statement at 100.
const UPSERT_BATCH_SIZE = 50;
const TOUCH_CHUNK_SIZE = 97; // + 3 params (last_seen, categories_version, board)

interface ExistingRow {
  job_id: string;
  repost_hash: string;
  url: string;
  title: string;
  country: string | null;
  city: string | null;
  tier: string;
  level: string | null;
  categories: string;
}

function sameContent(row: ExistingRow, job: NormalizedJob): boolean {
  return (
    row.repost_hash === job.repostHash &&
    row.url === job.url &&
    row.title === job.title &&
    (row.country ?? null) === (job.country ?? null) &&
    (row.city ?? null) === (job.city ?? null) &&
    row.tier === job.tier &&
    (row.level ?? null) === (job.level ?? null) &&
    row.categories === categoriesValue(job)
  );
}

function rowFromJob(job: NormalizedJob): ExistingRow {
  return {
    job_id: job.jobId,
    repost_hash: job.repostHash,
    url: job.url,
    title: job.title,
    country: job.country,
    city: job.city,
    tier: job.tier as string,
    level: job.level,
    categories: categoriesValue(job),
  };
}

const UPSERT_SQL = `INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url,
   country, city, tier, level, categories, categories_version, title, published_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(board, job_id) DO UPDATE SET
     last_seen = excluded.last_seen, url = excluded.url, title = excluded.title,
     country = excluded.country, city = excluded.city, tier = excluded.tier,
     level = excluded.level, categories = excluded.categories,
     categories_version = excluded.categories_version,
     repost_hash = excluded.repost_hash,
     published_at = COALESCE(jobs.published_at, excluded.published_at)`;

// Upsert by (board, job_id). Two-key scheme (DESIGN.md §4): the list-level
// hash is stored now; a changed hash bumps url; descriptions re-hash in Step 3.
//
// Batched to avoid N+1 D1 round-trips: one SELECT per board, then chunked
// db.batch() upserts for new/changed rows and chunked last_seen bumps for
// rows whose content is unchanged.
export async function persistJobs(
  db: D1Database,
  jobs: NormalizedJob[],
  nowSec: number
): Promise<PersistResult> {
  const result: PersistResult = { seen: 0, newCount: 0, updated: 0, newJobs: [] };
  if (jobs.length === 0) return result;

  const byBoard = new Map<string, NormalizedJob[]>();
  for (const job of jobs) {
    const list = byBoard.get(job.board);
    if (list) list.push(job);
    else byBoard.set(job.board, [job]);
  }

  const upserts: D1PreparedStatement[] = [];
  const touches: D1PreparedStatement[] = [];

  for (const [board, boardJobs] of byBoard) {
    const { results } = await db
      .prepare(
        `SELECT job_id, repost_hash, url, title, country, city, tier, level, categories
         FROM jobs WHERE board = ?`
      )
      .bind(board)
      .all<ExistingRow>();
    const existing = new Map<string, ExistingRow>();
    for (const row of results ?? []) existing.set(row.job_id, row);

    // Last write wins per job_id; ids that end up needing an upsert.
    const toUpsert = new Map<string, NormalizedJob>();
    const toTouch = new Set<string>();

    for (const job of boardJobs) {
      result.seen += 1;
      const row = existing.get(job.jobId);
      if (!row) {
        result.newCount += 1;
        result.newJobs.push(job);
        toUpsert.set(job.jobId, job);
        toTouch.delete(job.jobId);
      } else {
        if (row.repost_hash !== job.repostHash) result.updated += 1;
        if (sameContent(row, job)) {
          if (!toUpsert.has(job.jobId)) toTouch.add(job.jobId);
        } else {
          toUpsert.set(job.jobId, job);
          toTouch.delete(job.jobId);
        }
      }
      // Later duplicates in the same run compare against what we just wrote.
      existing.set(job.jobId, rowFromJob(job));
    }

    for (const job of toUpsert.values()) {
      upserts.push(
        db.prepare(UPSERT_SQL).bind(
          job.board, job.jobId, nowSec, nowSec, job.repostHash, job.url,
          job.country, job.city, job.tier, job.level, categoriesValue(job), CATEGORIES_VERSION, job.title,
          job.publishedAt ?? null
        )
      );
    }

    const ids = [...toTouch];
    for (let i = 0; i < ids.length; i += TOUCH_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + TOUCH_CHUNK_SIZE);
      touches.push(
        db
          .prepare(
            `UPDATE jobs SET last_seen = ?, categories_version = ? WHERE board = ? AND job_id IN (${chunk.map(() => "?").join(", ")})`
          )
          .bind(nowSec, CATEGORIES_VERSION, board, ...chunk)
      );
    }
  }

  const statements = [...upserts, ...touches];
  for (let i = 0; i < statements.length; i += UPSERT_BATCH_SIZE) {
    await db.batch(statements.slice(i, i + UPSERT_BATCH_SIZE));
  }
  return result;
}

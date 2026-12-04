import type { NormalizedJob } from "./types.js";

export interface PersistResult {
  seen: number;
  newCount: number;
  updated: number;
  droppedNonEu: number;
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
         tier = ?, level = ?, categories = ?, repost_hash = ? WHERE board = ? AND job_id = ?`
      )
      .bind(
        nowSec, job.url, job.title, job.country, job.city, job.tier, job.level,
        JSON.stringify(job.categories), job.repostHash, job.board, job.jobId
      )
      .run();
    result.seen += 1;
    if (hashChanged) result.updated += 1;
    return false;
  } else {
    await db
      .prepare(
        `INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url,
         country, city, tier, level, categories, title)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        job.board, job.jobId, nowSec, nowSec, job.repostHash, job.url,
        job.country, job.city, job.tier, job.level, JSON.stringify(job.categories), job.title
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

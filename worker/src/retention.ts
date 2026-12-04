import type { Env } from "./types.js";

const DEFAULT_RUNS_DAYS = 60;
const DEFAULT_DIGESTS_DAYS = 90;
const DEFAULT_DRAFTS_KEEP = 3;
const BATCH = 1000;
const MAX_BATCHES = 20; // per table per invocation; the next night continues any backlog

function intVar(v: string | undefined, def: number, min: number): number {
  const n = v === undefined ? NaN : Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= min ? n : def;
}

export interface PruneCounts {
  runs: number;
  digests: number;
  drafts: number;
}

async function loop(db: D1Database, sql: string, binds: unknown[]): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const res = await db.prepare(sql).bind(...binds).run();
    const n = res.meta?.changes ?? 0;
    total += n;
    if (n < BATCH) break;
  }
  return total;
}

// Prunes only runs / digests / drafts. Never touches applications, application_events, scores or jobs.
export async function pruneOld(env: Env, now = Math.floor(Date.now() / 1000)): Promise<PruneCounts> {
  const runsDays = intVar(env.RETAIN_RUNS_DAYS, DEFAULT_RUNS_DAYS, 1);
  const digestDays = intVar(env.RETAIN_DIGESTS_DAYS, DEFAULT_DIGESTS_DAYS, 1);
  const draftsKeep = intVar(env.RETAIN_DRAFTS_PER_JOB, DEFAULT_DRAFTS_KEEP, 1);
  const day = 86400;

  // Keep the newest digest run: buildDigest() uses it as the `since` watermark.
  const runs = await loop(
    env.DB,
    `DELETE FROM runs WHERE id IN (
       SELECT id FROM runs WHERE started_at < ?
         AND id NOT IN (SELECT id FROM runs WHERE kind = 'digest' ORDER BY started_at DESC, id DESC LIMIT 1)
       LIMIT ${BATCH})`,
    [now - runsDays * day]
  );

  // Always keep the latest digest.
  const digests = await loop(
    env.DB,
    `DELETE FROM digests WHERE id IN (
       SELECT id FROM digests WHERE created_at < ?
         AND id NOT IN (SELECT id FROM digests ORDER BY created_at DESC, id DESC LIMIT 1)
       LIMIT ${BATCH})`,
    [now - digestDays * day]
  );

  const drafts = await loop(
    env.DB,
    `DELETE FROM drafts WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY profile_id, job_hash ORDER BY created_at DESC, id DESC) AS rn
         FROM drafts
       ) WHERE rn > ? LIMIT ${BATCH})`,
    [draftsKeep]
  );

  return { runs, digests, drafts };
}

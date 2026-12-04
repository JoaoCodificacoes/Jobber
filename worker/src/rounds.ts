// Scrape rounds: one row per cron run, so the digest is built only after every
// company message of that run has reached a final outcome (success, final
// failure after all retries, or browser-quota skip) — or, as a safety net,
// when a delayed fallback message fires. Each digest covers a fixed
// (since, until] window on jobs.first_seen that starts where the previous
// digest's window ended, so no role is skipped or reported twice.

/** Keep in sync with `max_retries` of the job-scrape consumer in wrangler.toml. */
export const MAX_RETRIES = 2;
/** message.attempts on the last delivery before the message goes to the DLQ. */
export const MAX_ATTEMPTS = MAX_RETRIES + 1;
/** Fallback digest delay (Queues allow up to 12 h). Cron is 04:00 UTC. */
export const DIGEST_FALLBACK_DELAY_SECONDS = 4 * 3600;

export type CompanyOutcome = "done" | "failed";

export interface RoundState {
  id: number;
  started_at: number;
  expected: number;
  done: number;
  failed: number;
  digest_enqueued_at: number | null;
  digest_built_at: number | null;
}

export async function createRound(db: D1Database, startedAt: number, expected: number): Promise<number> {
  const row = await db
    .prepare("INSERT INTO scrape_rounds (started_at, expected) VALUES (?, ?) RETURNING id")
    .bind(startedAt, expected)
    .first<{ id: number }>();
  if (!row) throw new Error("scrape_rounds insert returned no id");
  return row.id;
}

export async function getRound(db: D1Database, roundId: number): Promise<RoundState | null> {
  return db
    .prepare(
      "SELECT id, started_at, expected, done, failed, digest_enqueued_at, digest_built_at FROM scrape_rounds WHERE id = ?"
    )
    .bind(roundId)
    .first<RoundState>();
}

/**
 * Map a delivery result to a round outcome. A thrown error only counts as a
 * failure on the final attempt; earlier attempts will be retried by the queue.
 */
export function finalOutcome(result: "success" | "skipped" | "error", attempts: number): CompanyOutcome | null {
  if (result === "success") return "done";
  if (result === "skipped") return "failed";
  return attempts >= MAX_ATTEMPTS ? "failed" : null;
}

export interface SettleResult {
  done: number;
  failed: number;
  expected: number;
  /** True for exactly one caller: the one that must enqueue the digest. */
  enqueueDigest: boolean;
}

/**
 * Record a company's final outcome for a round. Idempotent per
 * (round, company): a redelivered message cannot double-count, because the
 * counters are recomputed from scrape_round_items inside the same
 * transaction. The caller that observes the round complete AND wins the
 * digest_enqueued_at guard is told to enqueue the digest.
 */
export async function recordCompanyOutcome(
  db: D1Database,
  roundId: number,
  companyId: number,
  outcome: CompanyOutcome,
  nowSec: number
): Promise<SettleResult> {
  const [, upd] = await db.batch<{ done: number; failed: number; expected: number }>([
    db
      .prepare(
        `INSERT INTO scrape_round_items (round_id, company_id, outcome, at) VALUES (?, ?, ?, ?)
         ON CONFLICT (round_id, company_id) DO NOTHING`
      )
      .bind(roundId, companyId, outcome, nowSec),
    db
      .prepare(
        `UPDATE scrape_rounds SET
           done   = (SELECT COUNT(*) FROM scrape_round_items WHERE round_id = ?1 AND outcome = 'done'),
           failed = (SELECT COUNT(*) FROM scrape_round_items WHERE round_id = ?1 AND outcome = 'failed')
         WHERE id = ?1
         RETURNING done, failed, expected`
      )
      .bind(roundId),
  ]);
  const row = upd.results?.[0];
  if (!row) return { done: 0, failed: 0, expected: 0, enqueueDigest: false };
  let enqueueDigest = false;
  if (row.done + row.failed >= row.expected) {
    const claim = await db
      .prepare(
        `UPDATE scrape_rounds SET digest_enqueued_at = ?
         WHERE id = ? AND digest_enqueued_at IS NULL AND digest_built_at IS NULL RETURNING id`
      )
      .bind(nowSec, roundId)
      .first<{ id: number }>();
    enqueueDigest = claim != null;
  }
  return { ...row, enqueueDigest };
}

/** Mark the digest as enqueued without counting (e.g. a round with 0 companies). */
export async function claimDigestEnqueue(db: D1Database, roundId: number, nowSec: number): Promise<boolean> {
  const claim = await db
    .prepare(
      "UPDATE scrape_rounds SET digest_enqueued_at = ? WHERE id = ? AND digest_enqueued_at IS NULL RETURNING id"
    )
    .bind(nowSec, roundId)
    .first<{ id: number }>();
  return claim != null;
}

/**
 * The next digest window: (end of the previous digest's window, now].
 * Legacy digests (before until_at existed) end at their created_at.
 */
export async function nextDigestWindow(db: D1Database, nowSec: number): Promise<{ since: number; until: number; first: boolean }> {
  const row = await db
    .prepare("SELECT MAX(COALESCE(until_at, created_at)) AS last FROM digests")
    .first<{ last: number | null }>();
  const since = row?.last ?? 0;
  return { since, until: Math.max(nowSec, since), first: row?.last == null };
}

/**
 * Store a digest. For a round, the insert and the digest_built_at guard run
 * in one D1 batch (a transaction), so at most one digest is stored per round
 * even if the completion message and the fallback race. Returns false if the
 * round's digest was already built (nothing stored).
 */
export async function commitDigest(
  db: D1Database,
  d: { roundId: number | null; createdAt: number; since: number; until: number; markdown: string }
): Promise<boolean> {
  if (d.roundId == null) {
    await db
      .prepare("INSERT INTO digests (created_at, since, until_at, markdown) VALUES (?, ?, ?, ?)")
      .bind(d.createdAt, d.since, d.until, d.markdown)
      .run();
    return true;
  }
  const [, upd] = await db.batch<{ id: number }>([
    db
      .prepare(
        `INSERT INTO digests (created_at, since, until_at, round_id, markdown)
         SELECT ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM scrape_rounds WHERE id = ? AND digest_built_at IS NULL)`
      )
      .bind(d.createdAt, d.since, d.until, d.roundId, d.markdown, d.roundId),
    db
      .prepare("UPDATE scrape_rounds SET digest_built_at = ? WHERE id = ? AND digest_built_at IS NULL RETURNING id")
      .bind(d.createdAt, d.roundId),
  ]);
  return (upd.results?.length ?? 0) > 0;
}

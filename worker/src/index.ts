/**
 * Jobber — Step 1 skeleton (PR #1).
 * Scope: cron → queue wiring + `runs` audit rows. No fetching, no AI.
 * Fetch/normalize/hash land in PR #2 (digest); AI in PR #3.
 */

export interface CompanyRow {
  id: number;
  name: string;
  board_type: string;
  slug: string;
  config_json: string;
  active: 0 | 1;
}

export interface ScrapeMessage {
  type: "company" | "digest";
  companyId?: number;
}

interface Env {
  SCRAPE_QUEUE: Queue<ScrapeMessage>;
  DB: D1Database;
  RAW: R2Bucket;
}

export default {
  /** Cron (04:00 UTC daily): enqueue one message per active company, then a digest sentinel. */
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const startedAt = Math.floor(Date.now() / 1000);
    const { results } = await env.DB.prepare(
      "SELECT id FROM companies WHERE active = 1"
    ).all<{ id: number }>();

    const messages = (results ?? []).map((row) => ({
      body: { type: "company", companyId: row.id } satisfies ScrapeMessage,
    }));
    if (messages.length > 0) {
      await env.SCRAPE_QUEUE.sendBatch(messages);
    }
    // FIFO is best-effort; digest is computed from last_seen > last_digest_at,
    // so ordering does not matter for correctness.
    await env.SCRAPE_QUEUE.send({ type: "digest" } satisfies ScrapeMessage);

    await env.DB.prepare(
      "INSERT INTO runs (started_at, kind, companies, messages, bytes, notes) VALUES (?, ?, ?, ?, ?, ?)"
    )
      .bind(
        startedAt,
        "cron",
        messages.length,
        messages.length + 1,
        0,
        "skeleton: enqueue only"
      )
      .run();
  },

  /** Queue consumer: Step 1 processes nothing; each batch is audited only. */
  async queue(batch: MessageBatch<ScrapeMessage>, env: Env): Promise<void> {
    const startedAt = Math.floor(Date.now() / 1000);
    let companies = 0;
    let digests = 0;
    for (const message of batch.messages) {
      if (message.body.type === "company") {
        companies += 1;
        // PR #2: fetch light endpoint, normalize, content-hash, D1 upsert.
        message.ack();
      } else {
        digests += 1;
        // PR #2: render digest for jobs with last_seen > last digest run.
        message.ack();
      }
    }
    await env.DB.prepare(
      "INSERT INTO runs (started_at, kind, companies, messages, bytes, notes) VALUES (?, ?, ?, ?, ?, ?)"
    )
      .bind(
        startedAt,
        "queue-batch",
        companies,
        companies + digests,
        0,
        `skeleton: acked only; digests=${digests}`
      )
      .run();
  },
};

import { fetchAshby } from "./fetchers/ashby.js";
import { fetchGreenhouse } from "./fetchers/greenhouse.js";
import { fetchLever } from "./fetchers/lever.js";
import { fetchSmartrecruiters } from "./fetchers/smartrecruiters.js";
import { persistJob } from "./jobs.js";
import { normalizeRaw } from "./normalize.js";
import { renderMarkdown, type DigestRow } from "./digest.js";
import { DEFAULT_PROFILE, MAX_SCORES_PER_BATCH, scoreJob } from "./ai.js";
import type { Env, NormalizedJob, RawJob, ScrapeMessage } from "./types.js";

async function scoreNewJobs(env: Env, newJobs: { job: NormalizedJob; raw: RawJob; company: string }[]): Promise<{ scored: number; errors: string[] }> {
  let scored = 0;
  const scoreErrors: string[] = [];
  for (const { job, raw, company } of newJobs) {
    if (scored >= MAX_SCORES_PER_BATCH) break;
    if (job.level === "senior") continue; // profile excludes senior; digest keeps them unfiltered
    const res = await scoreJob(env.AI, DEFAULT_PROFILE, {
      title: job.title,
      location: job.locationText,
      description: raw.description,
      company,
    });
    if (!res.ok) {
      scoreErrors.push(`${job.title.slice(0, 40)}: ${res.error}`);
      continue;
    }
    const rec = res.record;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO scores (job_hash, profile_id, fit, quality, quality_flags, extracted_json, model, scored_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        job.repostHash,
        rec.fit,
        rec.quality,
        JSON.stringify(rec.quality_flags),
        JSON.stringify(rec),
        "llama-3.1-8b",
        Math.floor(Date.now() / 1000)
      )
      .run();
    scored += 1;
  }
  return { scored, errors: scoreErrors };
}

interface CompanyRow {
  id: number;
  name: string;
  board_type: string;
  slug: string;
  config_json: string;
}

type Fetcher = (opts: {
  slug: string;
  config?: Record<string, unknown>;
  proxy?: { scrapingantApiKey?: string; scraperApiKey?: string };
}) => Promise<{ externalId: string; title: string; locationText: string; url: string }[]>;

const FETCHERS: Record<string, Fetcher> = {
  ashby: fetchAshby as Fetcher,
  greenhouse: fetchGreenhouse as Fetcher,
  lever: fetchLever as Fetcher,
  smartrecruiters: fetchSmartrecruiters as Fetcher,
};

async function recordRun(
  db: D1Database,
  kind: string,
  fields: { companies?: number; messages?: number; bytes?: number; notes?: string }
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO runs (started_at, kind, companies, messages, bytes, notes) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(
      Math.floor(Date.now() / 1000),
      kind,
      fields.companies ?? 0,
      fields.messages ?? 0,
      fields.bytes ?? 0,
      fields.notes ?? ""
    )
    .run();
}

async function processCompany(env: Env, companyId: number): Promise<string> {
  const company = await env.DB.prepare(
    "SELECT id, name, board_type, slug, config_json FROM companies WHERE id = ?"
  )
    .bind(companyId)
    .first<CompanyRow>();
  if (!company) return `company ${companyId}: not found`;

  const fetcher = FETCHERS[company.board_type];
  if (!fetcher) return `${company.name}: board_type ${company.board_type} not fetchable yet`;

  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(company.config_json || "{}");
  } catch {
    config = {};
  }

  let rawJobs: Awaited<ReturnType<Fetcher>>;
  try {
    rawJobs = await fetcher({
      slug: company.slug,
      config,
      proxy: {
        scrapingantApiKey: env.SCRAPINGANT_API_KEY,
        scraperApiKey: env.SCRAPER_API_KEY,
      },
    });
  } catch (err) {
    throw new Error(`${company.name} (${company.board_type}:${company.slug}): ${String(err instanceof Error ? err.message : err).slice(0, 120)}`);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const counts = { seen: 0, newCount: 0, updated: 0 };
  let droppedNonEu = 0;
  const newJobs: { job: NormalizedJob; raw: RawJob; company: string }[] = [];

  for (const raw of rawJobs) {
    const job = await normalizeRaw(company.board_type, company.slug, raw);
    if (!job) {
      droppedNonEu += 1;
      continue;
    }
    const isNew = await persistJob(env.DB, job, nowSec, counts);
    if (isNew) newJobs.push({ job, raw, company: company.name });
  }

  const { scored, errors } = await scoreNewJobs(env, newJobs);
  const errNote = errors.length > 0 ? `; ${errors.length} score errors: ${errors.slice(0, 2).join(" | ").slice(0, 120)}` : "";

  return `${company.name} (${company.board_type}:${company.slug}): ${rawJobs.length} jobs, ${counts.newCount} new, ${counts.updated} changed, ${droppedNonEu} non-EU dropped, ${scored} scored${errNote}`;
}

async function buildDigest(env: Env): Promise<string> {
  const last = await env.DB.prepare(
    "SELECT started_at FROM runs WHERE kind = 'digest' ORDER BY started_at DESC LIMIT 1"
  ).first<{ started_at: number }>();
  const since = last?.started_at ?? 0;

  const { results } = await env.DB.prepare(
    `SELECT j.tier, c.name AS company, j.title, j.city, j.country, j.level, j.url,
            s.fit, s.quality, s.quality_flags
     FROM jobs j
     JOIN companies c ON c.board_type || ':' || c.slug = j.board
     LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = 1
     WHERE j.first_seen > ?
     ORDER BY j.tier, (s.fit IS NULL), (s.fit ?? 0) DESC, c.name`
  )
    .bind(since)
    .all<DigestRow>();

  const markdown = renderMarkdown(results ?? [], last ? "last digest" : "the beginning");
  await env.DB.prepare(
    "INSERT INTO digests (created_at, since, markdown) VALUES (?, ?, ?)"
  )
    .bind(Math.floor(Date.now() / 1000), since, markdown)
    .run();
  await recordRun(env.DB, "digest", { notes: `digest: ${(results ?? []).length} new roles` });
  return markdown;
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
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
    await env.SCRAPE_QUEUE.send({ type: "digest" } satisfies ScrapeMessage);

    await recordRun(env.DB, "cron", {
      companies: messages.length,
      messages: messages.length + 1,
      notes: "enqueued",
    });
    void startedAt;
  },

  async queue(batch: MessageBatch<ScrapeMessage>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      try {
        if (message.body.type === "company") {
          const note = await processCompany(env, message.body.companyId!);
          await recordRun(env.DB, "queue-batch", { companies: 1, notes: note });
          message.ack();
        } else {
          const markdown = await buildDigest(env);
          await recordRun(env.DB, "queue-batch", {
            messages: 1,
            notes: `digest built: ${markdown.length} bytes`,
          });
          message.ack();
        }
      } catch (err) {
        // Retry (max_retries=2) then DLQ; visible via queue depth in future digest.
        message.retry();
        await recordRun(env.DB, "queue-batch", {
          notes: `ERROR ${String(err).slice(0, 200)}`,
        });
      }
    }
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/digest") {
      const token = url.searchParams.get("token") ?? request.headers.get("authorization")?.replace(/^Bearer /, "");
      if (!env.DIGEST_TOKEN || token !== env.DIGEST_TOKEN) {
        return new Response("not found", { status: 404 });
      }
      const latest = await env.DB.prepare(
        "SELECT markdown FROM digests ORDER BY created_at DESC LIMIT 1"
      ).first<{ markdown: string }>();
      if (!latest) return new Response("no digest yet — cron runs 04:00 UTC daily", { status: 200 });
      return new Response(latest.markdown, {
        headers: { "content-type": "text/markdown; charset=utf-8" },
      });
    }
    if (url.pathname === "/ai-test") {
      const token = url.searchParams.get("token") ?? "";
      if (!env.DIGEST_TOKEN || token !== env.DIGEST_TOKEN) {
        return new Response("not found", { status: 404 });
      }
      const run = env.AI.run as unknown as (
        model: string,
        inputs: Record<string, unknown>,
        options?: unknown
      ) => Promise<{ response?: string }>;
      const out: Record<string, string> = {};
      const probes: [string, Record<string, unknown>][] = [
        ["@cf/mistralai/mistral-small-3.1-24b-instruct", { messages: [{ role: "user", content: "Reply with strict JSON: {\"ok\":true}" }] }],
        ["@cf/baai/bge-small-en-v1.5", { text: ["payments engineer"] }],
        ["@cf/meta/llama-3.2-11b-vision-instruct", { messages: [{ role: "user", content: "say ok" }] }],
      ];
      for (const [model, inputs] of probes) {
        try {
          const r = await run(model, inputs, {});
          out[model] = `OK: ${JSON.stringify(r).slice(0, 100)}`;
        } catch (e) {
          out[model] = `ERR: ${String(e instanceof Error ? e.message : e).slice(0, 140)}`;
        }
      }
      out["binding-keys"] = Object.keys(env.AI ?? {}).join(",");
      return new Response(JSON.stringify(out, null, 2), {
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  },
};

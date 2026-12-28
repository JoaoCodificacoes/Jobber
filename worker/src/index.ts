import { fetchAmazon } from "./fetchers/amazon.js";
import { fetchAppleWeb, fetchJetBrainsWeb, fetchMetaWeb, fetchMicrosoftWeb } from "./fetchers/browser.js";
import { fetchAshby } from "./fetchers/ashby.js";
import { fetchGoogle } from "./fetchers/google.js";
import { fetchGreenhouse, fetchGreenhouseJobDescription } from "./fetchers/greenhouse.js";
import { fetchLever } from "./fetchers/lever.js";
import { fetchMicrosoft } from "./fetchers/microsoft.js";
import { fetchNetflix } from "./fetchers/netflix.js";
import { fetchSmartrecruiters } from "./fetchers/smartrecruiters.js";
import { fetchWorkday } from "./fetchers/workday.js";
import { FETCHABLE_BOARD_TYPES } from "./boards.js";
import { classifyCategories, CATEGORIES_VERSION, isSoftwareEngineeringRole } from "./categories.js";
import { persistJob, persistJobs, resolveJobKey } from "./jobs.js";
import { loadDescription, saveDescriptions } from "./descriptions.js";
import { JOIN_COMPANY } from "./sql.js";
import { normalizeRaw } from "./normalize.js";
import { pruneOld } from "./retention.js";
import { renderMarkdown, type DigestRow } from "./digest.js";
import {
  DIGEST_FALLBACK_DELAY_SECONDS,
  MAX_ATTEMPTS,
  claimDigestEnqueue,
  commitDigest,
  createRound,
  finalOutcome,
  getRound,
  nextDigestWindow,
  recordCompanyOutcome,
  type CompanyOutcome,
  type RoundState,
} from "./rounds.js";
import { MAX_SCORES_PER_BATCH, MODEL, scoreJob, type ProfileConfig } from "./ai.js";
import { loadProfileConfig, mergeIntoStoredJson, resolveProfile, skipLevels, validateProfileInput, type ResolvedProfile } from "./profile.js";
import puppeteer from "@cloudflare/puppeteer";
import { authorize, verifyClerkToken } from "./auth.js";
import { detectCompanyDeep, parseChatIntent, STATUSES, type DetectedCompany } from "./chat.js";
import { handleMcp, handleMcpAuthServerMetadata, handleMcpResourceMetadata } from "./mcp.js";
import { extractPdfCvText, factKeywords, loadFacts, parseCv, saveCv, type ParseReport } from "./facts.js";
import { factsToDoc } from "./cv/doc.js";
import { handleCv, handleDraft, type CvDeps } from "./cv/service.js";
import {
  PROVIDERS,
  callByokText,
  clearDefaultProvider,
  decryptStoredKey,
  deleteProvider,
  encryptApiKey,
  isProviderId,
  loadProviders,
  pickProvider,
  sanitizeModel,
  setDefaultProvider,
  saveProvider,
  verifyProviderModel,
} from "./byok.js";
import { enforceRateLimit } from "./ratelimit.js";
import type { Env, NormalizedJob, RawJob, ScrapeMessage } from "./types.js";
import { FREE_PLAN_SUBREQUEST_LIMIT, createBudget, type Budget } from "./budget.js";

// All profiles with their stored search config. Jobs/companies/descriptions
// are shared; scores, digests, drafts, applications, facts and BYOK keys are
// per profile.
async function renderHtmlPdf(env: Env, html: string): Promise<Uint8Array> {
  const browser = await (puppeteer as unknown as {
    launch(binding: unknown): Promise<{
      newPage(): Promise<{
        setContent(h: string, o?: unknown): Promise<unknown>;
        evaluate(fn: string): Promise<unknown>;
        pdf(o?: unknown): Promise<Buffer>;
      }>;
      close(): Promise<void>;
    }>;
  }).launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "load" });
    // Embedded CMU Serif must be decoded before printing, or the first page
    // falls back to the system serif.
    await page.evaluate("document.fonts.ready.then(() => true)");
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    return new Uint8Array(pdf);
  } finally {
    await browser.close();
  }
}

function cvDeps(env: Env): CvDeps {
  return {
    recordRun: (kind, notes) => recordRun(env.DB, kind, { notes }),
    renderPdf: (html) => renderHtmlPdf(env, html),
  };
}

async function listProfiles(env: Env): Promise<{ id: number; config: ProfileConfig }[]> {
  const { results } = await env.DB.prepare("SELECT id FROM profiles ORDER BY id").all<{ id: number }>();
  const out: { id: number; config: ProfileConfig }[] = [];
  for (const r of results ?? []) out.push({ id: r.id, config: await loadProfileConfig(env.DB, r.id) });
  return out;
}

async function scoreNewJobs(
  env: Env,
  profileId: number,
  profile: ProfileConfig,
  newJobs: { job: NormalizedJob; raw: RawJob; company: string }[],
  budget: Budget
): Promise<{ scored: number; errors: string[] }> {
  let scored = 0;
  const scoreErrors: string[] = [];
  const skip = new Set(skipLevels(profile));
  const facts = await loadFacts(env.DB, profileId);
  for (const { job, raw, company } of newJobs) {
    if (scored >= MAX_SCORES_PER_BATCH) break;
    if (job.level && skip.has(job.level)) continue; // profile exclude_levels; digest keeps them unfiltered
    if (job.tier && !profile.tiers.includes(job.tier)) continue;
    // Each AI run is a subrequest; once the invocation budget is spent the
    // remaining jobs stay unscored and scoreCatchup picks them up later.
    if (!budget.take(1)) break;
    const res = await scoreJob(env.AI, profile, {
      title: job.title,
      location: job.locationText,
      description: raw.description,
      company,
    }, facts);
    if (!res.ok) {
      scoreErrors.push(`${job.title.slice(0, 40)}: ${res.error}`);
      continue;
    }
    const rec = res.record;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO scores (job_hash, profile_id, fit, quality, quality_flags, extracted_json, match_json, fit_breakdown, model, scored_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        job.repostHash,
        profileId,
        rec.fit,
        rec.quality,
        JSON.stringify(rec.quality_flags),
        JSON.stringify(rec),
        JSON.stringify(rec.requirements),
        rec.fit_breakdown ? JSON.stringify(rec.fit_breakdown) : null,
        MODEL,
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
  browser?: unknown;
  fetch?: typeof fetch;
}) => Promise<{ externalId: string; title: string; locationText: string; url: string }[]>;

const FETCHERS: Record<string, Fetcher> = {
  amazon: fetchAmazon as unknown as Fetcher,
  ashby: fetchAshby as Fetcher,
  google: fetchGoogle as unknown as Fetcher,
  microsoft: fetchMicrosoft as unknown as Fetcher,
  netflix: fetchNetflix as unknown as Fetcher,
  workday: fetchWorkday as unknown as Fetcher,
  "microsoft-web": fetchMicrosoftWeb as unknown as Fetcher,
  "apple-web": fetchAppleWeb as unknown as Fetcher,
  "meta-web": fetchMetaWeb as unknown as Fetcher,
  "jetbrains-web": fetchJetBrainsWeb as unknown as Fetcher,
  greenhouse: fetchGreenhouse as Fetcher,
  lever: fetchLever as Fetcher,
  smartrecruiters: fetchSmartrecruiters as Fetcher,
};
for (const t of FETCHABLE_BOARD_TYPES) if (!FETCHERS[t]) throw new Error(`boards.json lists ${t} but FETCHERS has no fetcher`);
for (const t of Object.keys(FETCHERS)) if (!FETCHABLE_BOARD_TYPES.includes(t)) throw new Error(`FETCHERS has ${t} but boards.json does not list it`);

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

const BROWSER_BOARDS = new Set(["microsoft-web", "apple-web", "meta-web", "jetbrains-web"]);

// Subrequests (fetch + Workers AI runs) are counted against the free-plan cap
// of 50 per invocation. D1 binding queries are assumed NOT to count toward it
// (they fall under the separate internal-services limit; a single board already
// issues 2 D1 queries per listed job, hundreds per run, without hitting 50).
// The reserve covers anything outside this accounting (e.g. a redirect hop,
// which the runtime counts as its own subrequest).
const SUBREQUEST_RESERVE = 2;

async function processCompany(
  env: Env,
  companyId: number,
  inFetchHandler = false,
  getProfiles: () => Promise<{ id: number; config: ProfileConfig }[]> = () => listProfiles(env)
): Promise<string> {
  const budget = createBudget(FREE_PLAN_SUBREQUEST_LIMIT - SUBREQUEST_RESERVE);
  const company = await env.DB.prepare(
    "SELECT id, name, board_type, slug, config_json FROM companies WHERE id = ?"
  )
    .bind(companyId)
    .first<CompanyRow>();
  if (!company) return `company ${companyId}: not found`;

  // Browser Rendering launches get 429'd from queue-consumer invocations but
  // work from fetch invocations (verified with the /draft PDF route). When a
  // browser board is processed from the queue, call this worker's
  // /admin/browser-scrape route through the SELF service binding: that runs
  // the worker's fetch handler as a new fetch invocation, without sending the
  // token in a URL (no public round-trip, nothing lands in access logs).
  if (BROWSER_BOARDS.has(company.board_type) && !inFetchHandler) {
    const r = await env.SELF.fetch(
      new Request("https://internal/admin/browser-scrape", {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.DIGEST_TOKEN ?? ""}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ companyId: company.id }),
      })
    );
    if (!r.ok) {
      throw new Error(`${company.name}: browser-scrape self-fetch HTTP ${r.status}`);
    }
    const j = (await r.json()) as { note?: string };
    return j.note ?? `${company.name}: browser-scrape returned no note`;
  }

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
      browser: env.BROWSER,
      fetch: budget.fetch,
    });
  } catch (err) {
    throw new Error(`${company.name} (${company.board_type}:${company.slug}): ${String(err instanceof Error ? err.message : err).slice(0, 500)}`);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  let droppedNonEu = 0;
  let droppedNonSwe = 0;
  const normalized: { job: NormalizedJob; raw: RawJob }[] = [];

  for (const raw of rawJobs) {
    if (!isSoftwareEngineeringRole(raw.title)) {
      droppedNonSwe += 1;
      continue;
    }
    const job = await normalizeRaw(company.board_type, company.slug, company.name, raw);
    if (!job) {
      droppedNonEu += 1;
      continue;
    }
    normalized.push({ job, raw });
  }
  const counts = await persistJobs(env.DB, normalized.map((n) => n.job), nowSec);
  const keptJobs = normalized;
  const newSet = new Set(counts.newJobs);
  const newJobs: { job: NormalizedJob; raw: RawJob; company: string }[] = normalized
    .filter((n) => newSet.has(n.job))
    .map((n) => ({ job: n.job, raw: n.raw, company: company.name }));

  // Greenhouse: fetch real descriptions for the jobs we will score. Jobs are
  // scored in newJobs order, one AI run each, so before fetching a description
  // keep enough budget for that fetch plus the score of this job and of every
  // earlier one (a description without a score is wasted - it is not stored).
  const profiles = await getProfiles();
  // Descriptions are job-scoped (shared), so fetch them unless every profile
  // excludes the job's level.
  const skip = new Set(profiles.flatMap((p) => skipLevels(p.config)));
  if (company.board_type === "greenhouse") {
    let pendingScores = 0;
    for (const nj of newJobs) {
      if (nj.job.level && skip.has(nj.job.level)) continue;
      if (pendingScores >= MAX_SCORES_PER_BATCH) break;
      if (!nj.raw.description) {
        if (budget.remaining() - pendingScores < 2) break;
        const desc = await fetchGreenhouseJobDescription(company.slug, nj.job.jobId, budget.fetch);
        if (desc) nj.raw.description = desc;
      }
      pendingScores += 1;
    }
  }

  // Keep every description we have (list-level or just fetched) so /draft can
  // tailor CVs to the posting and scoreCatchup can re-use it.
  await saveDescriptions(
    env.DB,
    keptJobs
      .filter(({ raw }) => raw.description)
      .map(({ job, raw }) => ({
        board: job.board,
        jobId: job.jobId,
        text: raw.description!,
        source: company.board_type === "greenhouse" ? "greenhouse:job-page" : `${company.board_type}:list`,
      })),
    nowSec
  ).catch(() => 0); // never fail the scrape over description storage

  // Score new jobs for every profile (fit is per user); the invocation budget
  // is shared, so later profiles may get fewer scores - their catch-up runs
  // in the digest phase.
  let scored = 0;
  const errors: string[] = [];
  for (const p of profiles) {
    const r = await scoreNewJobs(env, p.id, p.config, newJobs, budget);
    scored += r.scored;
    errors.push(...r.errors);
  }
  const errNote = errors.length > 0 ? `; ${errors.length} score errors: ${errors.slice(0, 2).join(" | ").slice(0, 120)}` : "";

  return `${company.name} (${company.board_type}:${company.slug}): ${rawJobs.length} jobs, ${counts.newCount} new, ${counts.updated} changed, ${droppedNonEu} non-EU dropped, ${droppedNonSwe} non-SWE dropped, ${scored} scored for ${profiles.length} profiles${errNote}`;
}

async function scoreCatchup(env: Env, profileId: number, profile: ProfileConfig): Promise<number> {
  // Jobs persisted but never scored for this profile (subrequest-capped
  // batches, historical rows): score the oldest few on each digest run until
  // the backlog clears.
  const skip = skipLevels(profile);
  const tiers = profile.tiers.length ? profile.tiers : ["A", "B", "C"];
  const levelClause = skip.length ? `AND j.level NOT IN (${skip.map(() => "?").join(",")})` : "";
  const { results } = await env.DB.prepare(
    `SELECT j.repost_hash, j.title, j.level, j.city, j.country, j.tier, j.url, j.board, j.job_id, c.name AS company
     FROM jobs j
     LEFT JOIN companies c ON c.board_type || ':' || c.slug = j.board
     LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = ?
     WHERE s.job_hash IS NULL ${levelClause} AND j.tier IN (${tiers.map(() => "?").join(",")})
     ORDER BY j.tier, j.first_seen LIMIT 25`
  ).bind(profileId, ...skip, ...tiers).all<{ repost_hash: string; title: string; city: string; country: string; board: string; job_id: string; company: string | null }>();
  if (!results?.length) return 0;
  let scored = 0;
  const facts = await loadFacts(env.DB, profileId);
  for (const row of results) {
    const slug = row.board.includes(":") ? row.board.split(":")[1] : row.board;
    const res = await scoreJob(env.AI, profile, {
      title: row.title,
      location: [row.city, row.country].filter(Boolean).join(", "),
      description: (await loadDescription(env.DB, row.board, row.job_id)) ?? "",
      company: row.company ?? slug,
    }, facts);
    if (!res.ok) continue;
    const rec = res.record;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO scores (job_hash, profile_id, fit, quality, quality_flags, extracted_json, match_json, fit_breakdown, model, scored_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(row.repost_hash, profileId, rec.fit, rec.quality, JSON.stringify(rec.quality_flags), JSON.stringify(rec), JSON.stringify(rec.requirements), rec.fit_breakdown ? JSON.stringify(rec.fit_breakdown) : null, MODEL, Math.floor(Date.now() / 1000))
      .run();
    scored++;
  }
  return scored;
}

async function backfillCategories(env: Env, limit = 250): Promise<{ scanned: number; updated: number }> {
  const { results } = await env.DB.prepare(
    `SELECT j.board, j.job_id, j.title, c.name AS company
     FROM jobs j
     ${JOIN_COMPANY}
     WHERE j.categories_version < ?
     LIMIT ?`
  )
    .bind(CATEGORIES_VERSION, limit)
    .all<{ board: string; job_id: string; title: string; company: string }>();
  let updated = 0;
  for (const r of results ?? []) {
    let cats = classifyCategories(r.title, r.company);
    // Every job carries at least one label: an SWE title that matches no
    // domain rule still gets the Engineering tag instead of an empty set.
    if (cats.length === 0 && isSoftwareEngineeringRole(r.title)) cats = ["Engineering"];
    await env.DB.prepare(
      "UPDATE jobs SET categories = ?, categories_version = ? WHERE board = ? AND job_id = ?"
    )
      .bind(JSON.stringify(cats), CATEGORIES_VERSION, r.board, r.job_id)
      .run();
    if (cats.length > 0) updated += 1;
  }
  return { scanned: (results ?? []).length, updated };
}

async function buildDigest(
  env: Env,
  profileId: number,
  round: RoundState | null
): Promise<{ markdown: string; roles: number; committed: boolean }> {
  // Fixed window (since, until] that starts where this profile's previous
  // digest ended: a job is reported in exactly one digest per profile.
  const nowSec = Math.floor(Date.now() / 1000);
  const { since, until, first } = await nextDigestWindow(env.DB, profileId, nowSec);

  const { results } = await env.DB.prepare(
    `SELECT j.tier, c.name AS company, j.title, j.city, j.country, j.level, j.categories, j.url,
            s.fit, s.quality, s.quality_flags
     FROM jobs j
     ${JOIN_COMPANY}
     LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = ?
     WHERE j.first_seen > ? AND j.first_seen <= ?
     ORDER BY j.tier, (s.fit IS NULL), IFNULL(s.fit, 0) DESC, c.name`
  )
    .bind(profileId, since, until)
    .all<DigestRow>();

  let markdown = renderMarkdown(results ?? [], first ? "the beginning" : "last digest");
  if (round) {
    const pending = round.expected - round.done - round.failed;
    if (pending > 0) {
      markdown += `\n\n_Built by the fallback timer: ${pending} of ${round.expected} companies had not finished; their new roles will appear in the next digest._`;
    } else if (round.failed > 0) {
      markdown += `\n\n_${round.failed} of ${round.expected} companies failed or were skipped this round; check \`runs\`._`;
    }
  }
  const committed = await commitDigest(env.DB, {
    profileId,
    roundId: round?.id ?? null,
    createdAt: nowSec,
    since,
    until,
    markdown,
  });
  const roles = (results ?? []).length;
  if (committed) await recordRun(env.DB, "digest", { notes: `digest: ${roles} new roles` });
  return { markdown, roles, committed };
}

async function settleCompany(env: Env, roundId: number, companyId: number, outcome: CompanyOutcome): Promise<void> {
  // Never throws: a lost count only delays the digest to the fallback timer.
  try {
    const r = await recordCompanyOutcome(env.DB, roundId, companyId, outcome, Math.floor(Date.now() / 1000));
    if (r.enqueueDigest) {
      await env.SCRAPE_QUEUE.send({ type: "digest", roundId } satisfies ScrapeMessage);
      await recordRun(env.DB, "queue-batch", {
        notes: `round ${roundId} complete (${r.done} done, ${r.failed} failed of ${r.expected}); digest enqueued`,
      });
    }
  } catch (err) {
    await recordRun(env.DB, "queue-batch", {
      notes: `round ${roundId} accounting error: ${String(err).slice(0, 160)}`,
    }).catch(() => {});
  }
}

async function verifyClerkTokenInternal(
  _request: Request,
  env: Env,
  jwt: string
): Promise<{ ok: boolean; userId?: string }> {
  const fake = new Request("https://internal/", {
    headers: { authorization: `Bearer ${jwt}` },
  });
  const res = await verifyClerkToken(fake, env.CLERK_FAPI_HOST ?? "", env.CLERK_AUTHORIZED_PARTIES);
  void (() => 0);
  return res.ok ? { ok: true, userId: res.userId } : { ok: false };
}

// Authenticate, then map the principal to a profile (DESIGN.md §7).
// Unauthenticated -> 404 (as before: routes stay invisible); authenticated but
// not allowed (unknown Clerk user, or non-admin on an admin route) -> 403.
async function gate(
  request: Request,
  env: Env,
  url: URL,
  opts: { admin?: boolean } = {}
): Promise<ResolvedProfile | Response> {
  const auth = await authorize(request, env, url.searchParams.get("token"));
  if (!auth.ok) return new Response("not found", { status: 404 });
  const profile = await resolveProfile(env, auth);
  if (!profile) return new Response("forbidden: this account is not enabled", { status: 403 });
  if (opts.admin && !profile.isAdmin) return new Response("forbidden: admin only", { status: 403 });
  return profile;
}

// Upsert a detected company board and scrape it once, immediately, in this
// fetch context (browser boards OK). Shared by POST /companies/add and the
// MCP add_company tool; callers own auth, rate limiting and confirmation.
async function addCompanyBoard(
  env: Env,
  detected: DetectedCompany,
  name: string,
  runKind: string
): Promise<{ companyId: number; existed: boolean; note: string; error?: string }> {
  const existing = await env.DB.prepare(
    "SELECT id FROM companies WHERE board_type = ? AND slug = ?"
  ).bind(detected.boardType, detected.slug).first<{ id: number }>();
  let companyId: number;
  let existed = false;
  if (existing) {
    companyId = existing.id;
    existed = true;
    await env.DB.prepare("UPDATE companies SET active = 1 WHERE id = ?").bind(companyId).run();
  } else {
    const ins = await env.DB.prepare(
      "INSERT INTO companies (name, board_type, slug, config_json, active) VALUES (?, ?, ?, ?, 1)"
    ).bind(name, detected.boardType, detected.slug, JSON.stringify(detected.config)).run();
    companyId = Number(ins.meta.last_row_id);
  }
  let note: string;
  try {
    note = await processCompany(env, companyId, true);
  } catch (err) {
    await recordRun(env.DB, runKind, { companies: 1, notes: `${name}: scrape failed: ${String(err).slice(0, 200)}` });
    return { companyId, existed, note: "", error: String(err).slice(0, 300) };
  }
  await recordRun(env.DB, runKind, { companies: 1, notes: `${name}: ${note}` });
  return { companyId, existed, note };
}

const QUEUE_SEND_BATCH_LIMIT = 100;

// Shared by the cron handler and POST /admin/scrape-round (manual trigger):
// enqueue one scrape message per active company and arm the digest fallback.
async function startScrapeRound(
  env: Env,
  kind: "cron" | "manual"
): Promise<{ roundId: number; expected: number }> {
  const startedAt = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(
    "SELECT id FROM companies WHERE active = 1"
  ).all<{ id: number }>();

  // One round per cron run; the digest is enqueued by whichever consumer
  // settles the round's last company (see rounds.ts).
  const roundId = await createRound(env.DB, startedAt, (results ?? []).length);
  // Safety net first: if some company never settles (crash, lost count),
  // this delayed message builds the digest anyway; it no-ops if built.
  await env.SCRAPE_QUEUE.send(
    { type: "digest", roundId, fallback: true } satisfies ScrapeMessage,
    { delaySeconds: DIGEST_FALLBACK_DELAY_SECONDS }
  );

  const messages = (results ?? []).map((row) => ({
    body: { type: "company", companyId: row.id, roundId } satisfies ScrapeMessage,
  }));
  if (messages.length > 0) {
    // Cloudflare Queues caps sendBatch at 100 messages; rounds with more
    // active companies (157-company config) must be chunked or the whole
    // round fails at enqueue time.
    for (let i = 0; i < messages.length; i += QUEUE_SEND_BATCH_LIMIT) {
      await env.SCRAPE_QUEUE.sendBatch(messages.slice(i, i + QUEUE_SEND_BATCH_LIMIT));
    }
  } else if (await claimDigestEnqueue(env.DB, roundId, startedAt)) {
    await env.SCRAPE_QUEUE.send({ type: "digest", roundId } satisfies ScrapeMessage);
  }

  await recordRun(env.DB, kind, {
    companies: messages.length,
    messages: messages.length + 1,
    notes: `enqueued round ${roundId}`,
  });
  return { roundId, expected: messages.length };
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    await startScrapeRound(env, "cron");
  },

  async queue(batch: MessageBatch<ScrapeMessage>, env: Env): Promise<void> {
    // Load all profiles at most once per invocation.
    let profilesP: Promise<{ id: number; config: ProfileConfig }[]> | undefined;
    const getProfiles = () => (profilesP ??= listProfiles(env));
    for (const message of batch.messages) {
      const isCompany = message.body.type === "company";
      const roundId = message.body.roundId;
      let result: "success" | "skipped" | "error" = "error";
      try {
        if (isCompany) {
          const note = await processCompany(env, message.body.companyId!, false, getProfiles);
          await recordRun(env.DB, "queue-batch", { companies: 1, notes: note });
          message.ack();
          result = "success";
        } else {
          const round = roundId != null ? await getRound(env.DB, roundId) : null;
          if (round?.digest_built_at != null) {
            // Completion message and fallback both arrive; only one builds.
            message.ack();
            continue;
          }
          const profiles = await getProfiles();
          let caughtUp = 0;
          let digestsBuilt = 0;
          let digestBytes = 0;
          for (const p of profiles) {
            caughtUp += await scoreCatchup(env, p.id, p.config);
            const digest = await buildDigest(env, p.id, round);
            if (digest.committed) { digestsBuilt += 1; digestBytes += digest.markdown.length; }
          }
          if (round) {
            await env.DB.prepare(
              "UPDATE scrape_rounds SET digest_built_at = ? WHERE id = ? AND digest_built_at IS NULL"
            ).bind(Math.floor(Date.now() / 1000), round.id).run();
          }
          const backfill = await backfillCategories(env);
          await recordRun(env.DB, "queue-batch", {
            messages: 1,
            notes: `digests built for ${digestsBuilt}/${profiles.length} profiles${round ? ` (round ${round.id}${message.body.fallback ? ", fallback" : ""})` : ""}: ${digestBytes} bytes; scored catch-up: ${caughtUp}; backfill: ${backfill.updated}/${backfill.scanned} labeled`,
          });
          await pruneOld(env).then(
            (c) => recordRun(env.DB, "retention", { notes: `pruned runs=${c.runs} digests=${c.digests} drafts=${c.drafts}` }),
            (e) => console.error("retention failed", e)
          );
          message.ack();
        }
      } catch (err) {
        const msg = String(err instanceof Error ? err.message : err);
        // Browser-rendering 429 = daily free-tier quota exhausted. Retrying
        // just burns the quota faster; ack and let the next nightly cron retry
        // with a fresh quota.
        if (msg.includes("Rate limit exceeded")) {
          message.ack();
          result = "skipped";
          await recordRun(env.DB, "queue-batch", {
            notes: `SKIP (browser quota): ${msg.slice(0, 120)}`,
          });
        } else {
          // Retry (max_retries=2) then DLQ; visible via queue depth in future digest.
          message.retry();
          await recordRun(env.DB, "queue-batch", {
            notes: `ERROR (attempt ${message.attempts}/${MAX_ATTEMPTS}) ${String(err).slice(0, 200)}`,
          });
        }
      }
      if (isCompany && roundId != null) {
        const outcome = finalOutcome(result, message.attempts);
        if (outcome) await settleCompany(env, roundId, message.body.companyId!, outcome);
      }
    }
  },


  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/index.html" || url.pathname.startsWith("/assets/") || url.pathname.startsWith("/fonts/")) {
      return env.ASSETS.fetch(request);
    }
    if (url.pathname === "/config.js") {
      // Public Clerk config for the UI. FAPI host falls back to the one encoded in the publishable key.
      const pk = env.CLERK_PUBLISHABLE_KEY ?? "";
      let host = env.CLERK_FAPI_HOST ?? "";
      if (!host) { try { host = atob(pk.split("_").slice(2).join("_")).replace(/\$$/, ""); } catch { /* ignore */ } }
      return new Response(`window.JOBBER_CONFIG = ${JSON.stringify({ clerkPublishableKey: pk, clerkFapiHost: host })};`,
        { headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" } });
    }
    // ---- MCP OAuth discovery (src/mcp.ts): RFC 9728 protected-resource
    // metadata naming Clerk as authorization server, plus an
    // authorization-server metadata passthrough for clients that look here.
    if (
      url.pathname === "/.well-known/oauth-protected-resource/mcp" ||
      url.pathname === "/.well-known/oauth-protected-resource"
    ) {
      return handleMcpResourceMetadata(request, env);
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return await handleMcpAuthServerMetadata(request, env);
    }
    // ---- MCP endpoint (src/mcp.ts): Clerk OAuth (normal MCP connection),
    // Clerk session JWT, or dedicated MCP_TOKEN fallback; write tools are
    // confirm-before-act, enforced server-side there. ----
    if (url.pathname === "/mcp") {
      return await handleMcp(request, env, {
        recordRun: (kind, notes) => recordRun(env.DB, kind, { notes }),
        rateLimit: (kind, req, me) =>
          enforceRateLimit(kind === "write" ? env.RL_STRICT : env.RL_READ, req, me),
        detectCompany: (u) => detectCompanyDeep(u),
        addCompany: (detected, name) => addCompanyBoard(env, detected, name, "mcp-add-company"),
        createDraft: async (me, jobUid) => {
          // Reuse the draft handler as a POST (regenerate); the MCP layer
          // already applied RL_STRICT, so strictLimit is a no-op here.
          // Return a summary only — never the CV document.
          const res = await handleDraft(
            new Request("https://internal/mcp/create-draft", { method: "POST" }),
            env,
            me,
            jobUid,
            "",
            new URL("https://internal/mcp/create-draft"),
            { ...cvDeps(env), strictLimit: () => Promise.resolve(null) }
          );
          const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (!res.ok || !payload) {
            throw new Error(
              typeof payload?.error === "string" ? payload.error : `draft generation failed (HTTP ${res.status})`
            );
          }
          return {
            uid: payload.uid,
            job: payload.job,
            coverage: payload.coverage ?? null,
            unsupported: payload.unsupported ?? false,
            provider: payload.provider ?? null,
            created_at: payload.created_at ?? null,
          };
        },
      });
    }
    // ---- CV document + tailored drafts (auth-gated; see src/cv/service.ts) ----
    const cvMatch = url.pathname.match(/^\/(cv|facts)(\.pdf|\/ai)?$/);
    if (cvMatch && !(cvMatch[1] === "facts" && cvMatch[2] !== ".pdf")) {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const sub = (cvMatch[2] ?? "") as "" | "/ai" | ".pdf";
      const strict = sub !== "" || (request.method !== "GET" && request.method !== "HEAD" && request.method !== "PUT");
      const limited = await enforceRateLimit(strict ? env.RL_STRICT : env.RL_READ, request, me);
      if (limited) return limited;
      return await handleCv(request, env, me, sub, cvDeps(env));
    }
    if (url.pathname.startsWith("/draft/")) {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const raw = decodeURIComponent(url.pathname.slice("/draft/".length));
      const sub = raw.endsWith("/ai") ? "/ai" : raw.endsWith(".pdf") ? ".pdf" : "";
      const key = sub ? raw.slice(0, -sub.length) : raw;
      // Reads and saves are cheap; AI, PDF and (re)generation are strict.
      const strict = sub !== "" || request.method === "POST";
      const limited = await enforceRateLimit(strict ? env.RL_STRICT : env.RL_READ, request, me);
      if (limited) return limited;
      return await handleDraft(request, env, me, key, sub, url, {
        ...cvDeps(env),
        strictLimit: () => (strict ? Promise.resolve(null) : enforceRateLimit(env.RL_STRICT, request, me)),
      });
    }

    // ---- CV facts (auth-gated): upload/parse your CV, feed CV drafting ----
    if (url.pathname === "/facts") {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(request.method === "GET" ? env.RL_READ : env.RL_STRICT, request, me);
      if (limited) return limited;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

      if (request.method === "GET") {
        const facts = await loadFacts(env.DB, me.profileId);
        return json({ facts, keywords: facts ? factKeywords(facts) : [] });
      }
      if (request.method === "PUT" || request.method === "POST") {
        const contentType = request.headers.get("content-type") || "";
        let cvText = "";
        if (contentType.includes("application/pdf")) {
          try {
            cvText = (await extractPdfCvText(await request.arrayBuffer())).trim();
          } catch (err) {
            return json({ error: `could not read the PDF — ${err instanceof Error ? err.message : String(err)} — paste the plain text instead` }, 422);
          }
          if (cvText.length < 40) {
            return json({ error: "the PDF has no selectable text (it may be a scan) — paste the plain text of your CV instead" }, 422);
          }
        }
        const body = cvText
          ? ({ text: cvText } as { text?: unknown; facts?: unknown })
          : ((await request.json().catch(() => null)) as { text?: unknown; facts?: unknown } | null);
        // The ONE parse: CV text -> structured facts -> CV document, checked
        // line by line against the source (src/cv/completeness.ts). The
        // document is stored and edited from then on; it is never re-parsed.
        let facts: Record<string, unknown> | null = null;
        let report: ParseReport | null = null;
        let source = "";
        if (body?.facts && typeof body.facts === "object" && !Array.isArray(body.facts)) {
          facts = body.facts as Record<string, unknown>;
        } else if (typeof body?.text === "string" && body.text.trim().length >= 40) {
          source = body.text.trim();
          const rawOut: { raw?: string } = {};
          const parsed = await parseCv(env.AI as unknown as Parameters<typeof parseCv>[0], source, rawOut);
          if (!parsed) {
            const raw = rawOut.raw ?? "";
            await recordRun(env.DB, "cv-upload-failed", {
              notes: `unparseable model output for profile ${me.profileId} (${raw.length} chars, head: ${JSON.stringify(raw.slice(0, 200))}, tail: ${JSON.stringify(raw.slice(-120))})`,
            });
            return json({ error: "could not parse the CV text — paste the plain text of your CV and retry" }, 422);
          }
          facts = parsed.facts;
          report = parsed.report;
        } else {
          return json({ error: "provide the CV text (min 40 chars) or a facts object" }, 400);
        }
        const doc = factsToDoc(facts);
        await saveCv(env.DB, me.profileId, doc, { facts, source, report });
        await recordRun(env.DB, "cv-upload", {
          notes: `CV saved for profile ${me.profileId} (${factKeywords(facts).length} keywords${report ? `; ${report.lines} lines checked, ${report.repaired} restored, ${report.unplaced.length} unplaced` : ""})`,
        });
        return json({ ok: true, facts, keywords: factKeywords(facts), doc, report });
      }
      return json({ error: "unsupported" }, 405);
    }

    // ---- Search profile config (profiles.config_json; auth-gated) ----
    if (url.pathname === "/profile") {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      const profileId = me.profileId;

      if (request.method === "GET") {
        const row = await env.DB.prepare("SELECT id FROM profiles WHERE id = ?").bind(profileId).first();
        return json({ profile_id: profileId, stored: Boolean(row), config: await loadProfileConfig(env.DB, profileId) });
      }
      if (request.method === "PUT") {
        const body = await request.json().catch(() => null);
        const current = await loadProfileConfig(env.DB, profileId);
        const v = validateProfileInput(body, current);
        if (!v.ok) return json({ error: "invalid profile", details: v.errors }, 400);
        const row = await env.DB.prepare("SELECT config_json FROM profiles WHERE id = ?")
          .bind(profileId)
          .first<{ config_json: string }>();
        if (row) {
          await env.DB.prepare("UPDATE profiles SET config_json = ? WHERE id = ?")
            .bind(mergeIntoStoredJson(row.config_json, v.config), profileId)
            .run();
        } else {
          // profiles.user_id is NOT NULL REFERENCES users(id): create the row
          // only when a user exists to own it (single-user setup: the first user).
          const owner = await env.DB.prepare("SELECT MIN(id) AS id FROM users").first<{ id: number | null }>();
          if (owner?.id == null) {
            return json({ error: `profile ${profileId} does not exist and there is no users row to own it; insert a users row first` }, 409);
          }
          await env.DB.prepare("INSERT INTO profiles (id, user_id, config_json) VALUES (?, ?, ?)")
            .bind(profileId, owner.id, mergeIntoStoredJson(null, v.config))
            .run();
        }
        await recordRun(env.DB, "profile-settings", { notes: `updated profile ${profileId} search config` });
        return json({ ok: true, config: v.config });
      }
      return json({ error: "unsupported" }, 405);
    }

    // ---- BYOK AI providers (DESIGN.md §5; auth-gated, keys stored encrypted) ----
    if (url.pathname === "/ai/providers" || url.pathname.startsWith("/ai/providers/")) {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(request.method === "GET" ? env.RL_READ : env.RL_STRICT, request, me);
      if (limited) return limited;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

      if (request.method === "GET" && url.pathname === "/ai/providers") {
        const rows = await loadProviders(env.DB, me.profileId);
        return json({
          masterKeyConfigured: Boolean(env.BYOK_MASTER_KEY),
          providers: Object.entries(PROVIDERS).map(([id, p]) => ({
            provider: id,
            label: p.label,
            configured: rows.some((r) => r.provider === id),
            isDefault: rows.some((r) => r.provider === id && r.is_default),
            model: rows.find((r) => r.provider === id)?.model ?? null,
            defaultModel: p.model,
            models: p.models,
          })),
        });
      }

      if (request.method === "POST" && url.pathname === "/ai/providers/free/default") {
        await clearDefaultProvider(env.DB, me.profileId);
        await recordRun(env.DB, "ai-settings", { notes: "default provider -> free" });
        return json({ ok: true });
      }

      const checkMatch = url.pathname.match(/^\/ai\/providers\/([a-z]+)\/check-model$/);
      if (request.method === "POST" && checkMatch) {
        if (!isProviderId(checkMatch[1])) return json({ error: "unknown provider" }, 400);
        if (!env.BYOK_MASTER_KEY) return json({ error: "BYOK_MASTER_KEY secret not set on worker" }, 503);
        const body = (await request.json().catch(() => ({}))) as { model?: unknown };
        const model = sanitizeModel(body.model);
        if (!model) return json({ ok: true, valid: false, reason: "Invalid model ID — use letters, numbers, . _ - / :" });
        const row = (await loadProviders(env.DB, me.profileId)).find((r) => r.provider === checkMatch[1]);
        if (!row) return json({ error: "provider not configured" }, 400);
        let apiKey: string;
        try {
          apiKey = await decryptStoredKey(env.DB, env.BYOK_MASTER_KEY, me.profileId, row);
        } catch {
          return json({ ok: true, valid: false, reason: "Could not decrypt your saved API key — re-save it in Settings." });
        }
        const result = await verifyProviderModel(row.provider, apiKey, model);
        return json({ ok: true, ...result });
      }

      const defMatch = url.pathname.match(/^\/ai\/providers\/([a-z]+)\/default$/);
      if (request.method === "POST" && defMatch) {
        if (!isProviderId(defMatch[1])) return json({ error: "unknown provider" }, 400);
        if (!(await setDefaultProvider(env.DB, me.profileId, defMatch[1]))) return json({ error: "provider not configured" }, 404);
        await recordRun(env.DB, "ai-settings", { notes: `default provider -> ${defMatch[1]}` });
        return json({ ok: true });
      }

      const delMatch = url.pathname.match(/^\/ai\/providers\/([a-z]+)$/);
      if (request.method === "DELETE" && delMatch) {
        if (!isProviderId(delMatch[1])) return json({ error: "unknown provider" }, 400);
        await deleteProvider(env.DB, me.profileId, delMatch[1]);
        await recordRun(env.DB, "ai-settings", { notes: `removed ${delMatch[1]} key` });
        return json({ ok: true });
      }

      if (request.method === "PUT" && url.pathname === "/ai/providers") {
        const body = (await request.json().catch(() => ({}))) as { provider?: string; apiKey?: string; model?: string | null; makeDefault?: boolean };
        if (!isProviderId(body.provider)) return json({ error: "unknown provider" }, 400);
        if (!body.apiKey || body.apiKey.trim().length < 8) return json({ error: "apiKey required" }, 400);
        if (!env.BYOK_MASTER_KEY) return json({ error: "BYOK_MASTER_KEY secret not set on worker" }, 503);
        const keyB64 = await encryptApiKey(env.BYOK_MASTER_KEY, body.apiKey.trim(), me.profileId, body.provider);
        const model = sanitizeModel(body.model);
        if (body.model && !model) return json({ error: "invalid model" }, 400);
        await saveProvider(env.DB, me.profileId, body.provider, keyB64, model);
        if (body.makeDefault) await setDefaultProvider(env.DB, me.profileId, body.provider);
        await recordRun(env.DB, "ai-settings", { notes: `stored ${body.provider} key (encrypted)` });
        return json({ ok: true });
      }

      return json({ error: "unsupported" }, 405);
    }

    // ---- Browser-scrape relay (queue consumer calls this via the SELF service
    // binding so the browser session runs in a fetch context; token-gated via
    // Authorization header, companyId in the JSON body) ----
    // ---- Manual round trigger: same logic as the cron handler, on demand ----
    if (url.pathname === "/admin/scrape-round" && request.method === "POST") {
      const me = await gate(request, env, url, { admin: true });
      if (me instanceof Response) return me;
      const started = await startScrapeRound(env, "manual");
      return new Response(
        JSON.stringify({
          ok: true,
          roundId: started.roundId,
          expected: started.expected,
          note: "round enqueued; jobs appear as the queue drains, then the digest builds",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (url.pathname === "/admin/browser-scrape" && request.method === "POST") {
      const me = await gate(request, env, url, { admin: true });
      if (me instanceof Response) return me;
      const body = (await request.json().catch(() => ({}))) as { companyId?: unknown };
      const companyId = Number(body.companyId ?? url.searchParams.get("companyId"));
      if (!Number.isFinite(companyId) || companyId <= 0) {
        return new Response("bad companyId", { status: 400 });
      }
      try {
        const note = await processCompany(env, companyId, true);
        return new Response(JSON.stringify({ ok: true, note }),
          { headers: { "content-type": "application/json" } });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: String(err).slice(0, 300) }),
          { status: 500, headers: { "content-type": "application/json" } });
      }
    }

    // ---- Clerk admin (config fix + e2e test; token-gated, sk stays server-side) ----
    if (url.pathname.startsWith("/admin/clerk")) {
      const me = await gate(request, env, url, { admin: true });
      if (me instanceof Response) return me;
      if (!env.CLERK_SECRET_KEY) return new Response("CLERK_SECRET_KEY not set on worker", { status: 503 });
      const bapi = (path: string, init?: RequestInit) =>
        fetch(`https://api.clerk.com/v1${path}`, {
          ...init,
          headers: {
            authorization: `Bearer ${env.CLERK_SECRET_KEY}`,
            "content-type": "application/json",
            accept: "application/json",
            ...(init?.headers ?? {}),
          },
        });
      const workerUrl = env.WORKER_ORIGIN;

      if (url.pathname === "/admin/clerk" && request.method === "GET") {
        const r = await bapi("/instance");
        const j = (await r.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ status: r.status, instance: j }, null, 2),
          { headers: { "content-type": "application/json" } });
      }
      if (url.pathname === "/admin/clerk" && request.method === "POST") {
        const r0 = await bapi("/instance");
        const inst = (await r0.json()) as { allowed_origins?: string[]; development_origin?: string };
        const origins = new Set([...(inst.allowed_origins ?? []), "http://localhost:3000", workerUrl]);
        const r = await bapi("/instance", {
          method: "PATCH",
          body: JSON.stringify({
            allowed_origins: [...origins],
            development_origin: workerUrl,
          }),
        });
        const j = await r.text();
        return new Response(JSON.stringify({ status: r.status, body: j.slice(0, 500) }, null, 2),
          { headers: { "content-type": "application/json" } });
      }
      // e2e: create throwaway test user + active session + token, and verify
      // the middleware accepts it against a protected route.
      if (url.pathname === "/admin/clerk-test" && request.method === "POST") {
        const suffix = Math.random().toString(36).slice(2, 8);
        const userRes = await bapi("/users", {
          method: "POST",
          body: JSON.stringify({
            username: `jobber_e2e_${suffix}`,
            email_address: [`jobber-e2e-${suffix}@example.com`],
            first_name: "E2E",
            last_name: "Test",
            skip_password_checks: true,
            skip_password_requirement: true,
          }),
        });
        const user = (await userRes.json()) as { id?: string; errors?: unknown };
        if (!user.id) return new Response(JSON.stringify({ step: "user", user }, null, 2), { status: 502 });
        const sessRes = await bapi("/sessions", {
          method: "POST",
          body: JSON.stringify({ user_id: user.id, status: "active" }),
        });
        const sess = (await sessRes.json()) as { id?: string; errors?: unknown };
        if (!sess.id) return new Response(JSON.stringify({ step: "session", sess }, null, 2), { status: 502 });
        const tokRes = await bapi(`/sessions/${sess.id}/tokens`, { method: "POST" });
        const tok = (await tokRes.json()) as { jwt?: string; errors?: unknown };
        if (!tok.jwt) return new Response(JSON.stringify({ step: "token", tok }, null, 2), { status: 502 });
        const verify = await verifyClerkTokenInternal(request, env, tok.jwt);
        await bapi(`/users/${user.id}`, { method: "DELETE" });
        await recordRun(env.DB, "clerk-test", { notes: `e2e ${verify.ok ? "PASS" : "FAIL"} (user ${user.id}, deleted)` });
        return new Response(JSON.stringify({ jwt: tok.jwt.slice(0, 40) + "...", middleware: verify }, null, 2),
          { headers: { "content-type": "application/json" } });
      }
      if (url.pathname === "/admin/clerk-cleanup" && request.method === "POST") {
        const listRes = await bapi("/users?limit=100");
        const list = (await listRes.json()) as { data?: { id: string; email_addresses?: { email_address: string }[] }[] };
        const targets = (list.data ?? []).filter(u =>
          (u.email_addresses ?? []).some(e => e.email_address.startsWith("jobber-e2e-")));
        let deleted = 0;
        for (const u of targets) {
          const d = await bapi(`/users/${u.id}`, { method: "DELETE" });
          if (d.ok) deleted++;
        }
        return new Response(JSON.stringify({ found: targets.length, deleted }, null, 2),
          { headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    }

    // ---- Application tracker API (auth-gated) ----
    if (url.pathname === "/applications" || url.pathname.startsWith("/applications/")) {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(env.RL_READ, request, me);
      if (limited) return limited;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      const isStatus = (v: unknown): v is (typeof STATUSES)[number] =>
        typeof v === "string" && (STATUSES as readonly string[]).includes(v);
      const now = Math.floor(Date.now() / 1000);

      if (request.method === "GET" && url.pathname === "/applications") {
        const { results } = await env.DB.prepare(
          `SELECT a.id, a.job_uid, j.repost_hash AS job_hash, a.status, a.notes, a.applied_at, a.updated_at,
                  j.title, c.name AS company, j.tier, j.city, j.country, j.url,
                  s.fit, s.quality
           FROM applications a
           JOIN jobs j ON j.uid = a.job_uid
           ${JOIN_COMPANY}
           LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = ?1
           WHERE a.profile_id = ?1
           ORDER BY CASE a.status
             WHEN 'interviewing' THEN 0 WHEN 'applied' THEN 1 WHEN 'drafted' THEN 2
             WHEN 'interested' THEN 3 WHEN 'offer' THEN 4
             WHEN 'rejected' THEN 5 WHEN 'withdrawn' THEN 6 END, a.updated_at DESC`
        ).bind(me.profileId).all<Record<string, unknown>>();
        return json({ applications: results ?? [] });
      }

      const idMatch = url.pathname.match(/^\/applications\/(\d+)$/);
      if (idMatch) {
        const id = Number(idMatch[1]);
        if (request.method === "PATCH") {
          const body = (await request.json().catch(() => ({}))) as { status?: string; notes?: string };
          if (body.status !== undefined && !isStatus(body.status)) {
            return json({ error: "invalid status" }, 400);
          }
          const upd = await env.DB.prepare(
            `UPDATE applications SET status = COALESCE(?, status), notes = COALESCE(?, notes),
             applied_at = CASE WHEN ? = 'applied' AND applied_at IS NULL THEN ? ELSE applied_at END,
             updated_at = ? WHERE id = ? AND profile_id = ?`
          ).bind(body.status ?? null, body.notes ?? null, body.status ?? "", now, now, id, me.profileId).run();
          // Not this profile's application (or no such id): no event row, no write.
          if (!upd.meta.changes) {
            return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
          }
          if (body.status) {
            await env.DB.prepare(
              "INSERT INTO application_events (application_id, status, at) VALUES (?, ?, ?)"
            ).bind(id, body.status, now).run();
          }
          await recordRun(env.DB, "application", { notes: `app ${id} -> ${body.status ?? "notes"}` });
          return json({ ok: true });
        }
        if (request.method === "DELETE") {
          await env.DB.prepare("DELETE FROM application_events WHERE application_id = ?").bind(id).run();
          const del = await env.DB.prepare(
            "DELETE FROM applications WHERE id = ? AND profile_id = ?"
          ).bind(id, me.profileId).run();
          if (!del.meta.changes) {
            return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
          }
          await recordRun(env.DB, "application", { notes: `app ${id} deleted (discarded)` });
          return json({ ok: true });
        }
        return json({ error: "unsupported" }, 405);
      }

      if (request.method === "POST" && url.pathname === "/applications") {
        const body = (await request.json().catch(() => ({}))) as { job_uid?: string; job_hash?: string; status?: string; notes?: string };
        if (body.status !== undefined && !isStatus(body.status)) return json({ error: "invalid status" }, 400);
        // job_uid is the stable key; job_hash (repost_hash) is accepted for old clients.
        const key = body.job_uid ?? body.job_hash;
        if (!key) return json({ error: "job_uid required" }, 400);
        const jobKey = await resolveJobKey(env.DB, key);
        if (!jobKey) return json({ error: "job not found" }, 404);
        const status = body.status ?? "interested";
        await env.DB.prepare(
          `INSERT INTO applications (profile_id, job_uid, job_hash, status, notes, applied_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(profile_id, job_uid) DO UPDATE SET
             status = excluded.status, notes = COALESCE(excluded.notes, applications.notes),
             updated_at = excluded.updated_at`
        ).bind(me.profileId, jobKey.uid, jobKey.repost_hash, status, body.notes ?? null, status === "applied" ? now : null, now).run();
        const row = await env.DB.prepare(
          "SELECT id FROM applications WHERE profile_id = ? AND job_uid = ?"
        ).bind(me.profileId, jobKey.uid).first<{ id: number }>();
        await env.DB.prepare(
          "INSERT INTO application_events (application_id, status, at) VALUES (?, ?, ?)"
        ).bind(row!.id, status, now).run();
        await recordRun(env.DB, "application", { notes: `tracked ${jobKey.uid.slice(0, 60)} -> ${status}` });
        return json({ ok: true, id: row!.id });
      }
      return json({ error: "unsupported" }, 405);
    }

    // ---- Jobs list API for the UI (auth-gated, scored-first) ----
    if (url.pathname === "/jobs") {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(env.RL_READ, request, me);
      if (limited) return limited;
      const tier = url.searchParams.get("tier");
      const level = url.searchParams.get("level");
      // Server-side search + pagination (Discover). Without `page`/`limit`
      // the endpoint keeps its legacy behavior: one big window of 1000.
      const like = (raw: string | null) => {
        const t = (raw ?? "").trim();
        if (!t) return null;
        return "%" + t.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
      };
      const q = like(url.searchParams.get("q"));
      const city = like(url.searchParams.get("city"));
      const rawCategory = url.searchParams.get("category")?.trim();
      const category = rawCategory ? `%"${rawCategory}"%` : null;
      const pageNum = Math.max(1, Number(url.searchParams.get("page")) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 1000));
      const offset = (pageNum - 1) * pageSize;
      const where = `
         WHERE j.first_seen > ? ${tier ? "AND j.tier = ?" : ""} ${level === "junior" ? "AND j.level != 'senior'" : ""}
           AND j.categories LIKE '%\"Engineering\"%'
           ${q ? "AND (j.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR j.city LIKE ? ESCAPE '\\' OR j.country LIKE ? ESCAPE '\\')" : ""}
           ${city ? "AND j.city LIKE ? ESCAPE '\\'" : ""}
           ${category ? "AND j.categories LIKE ?" : ""}`;
      const whereParams = [
        Math.floor(Date.now() / 1000) - 30 * 86400,
        ...(tier ? [tier] : []),
        ...(q ? [q, q, q, q] : []),
        ...(city ? [city] : []),
        ...(category ? [category] : []),
      ];
      const [{ results }, countRow] = await Promise.all([
        env.DB.prepare(
          `SELECT j.uid, j.repost_hash, j.title, j.tier, j.level, j.categories, j.city, j.country, j.url, j.first_seen, j.published_at,
                  c.name AS company, s.fit, s.quality, s.quality_flags,
                  a.id AS application_id, a.status AS application_status
           FROM jobs j
           ${JOIN_COMPANY}
           LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = ?
           LEFT JOIN applications a ON a.job_uid = j.uid AND a.profile_id = ?
           ${where}
           ORDER BY s.fit DESC NULLS LAST, j.first_seen DESC
           LIMIT ? OFFSET ?`
        ).bind(me.profileId, me.profileId, ...whereParams, pageSize, offset)
         .all<Record<string, unknown>>(),
        env.DB.prepare(
          `SELECT COUNT(*) AS n
           FROM jobs j
           ${JOIN_COMPANY}
           ${where}`
        ).bind(...whereParams).first<{ n: number }>(),
      ]);
      const sweJobs = (results ?? []).filter((r) => isSoftwareEngineeringRole(String(r.title ?? "")));
      return new Response(JSON.stringify({ jobs: sweJobs, total: countRow?.n ?? sweJobs.length }), {
        headers: { "content-type": "application/json" },
      });
    }

    // ---- Chat-proposed company add (confirm-before-act): the URL is
    // re-classified server-side, the row is upserted, and a one-off scrape
    // runs immediately in this fetch context (browser boards OK).
    if (url.pathname === "/companies/add" && request.method === "POST") {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(env.RL_STRICT, request, me);
      if (limited) return limited;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      const body = (await request.json().catch(() => ({}))) as { url?: unknown; name?: unknown };
      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      if (!/^https?:\/\//i.test(rawUrl)) return json({ error: "valid company/board URL required" }, 400);
      const detected = await detectCompanyDeep(rawUrl).catch(() => null);
      if (!detected) {
        return json({ error: "no scrapeable board found — paste a careers/board URL (Greenhouse, Ashby, Lever, SmartRecruiters, Workday, or Amazon/Microsoft/Netflix/Google/Apple/Meta/JetBrains careers sites)" }, 422);
      }
      const name = (typeof body.name === "string" && body.name.trim() ? body.name.trim() : detected.name).slice(0, 80);
      const added = await addCompanyBoard(env, detected, name, "chat-add-company");
      if (added.error) {
        return json({ ok: false, companyId: added.companyId, existed: added.existed, error: added.error }, 500);
      }
      return json({ ok: true, companyId: added.companyId, existed: added.existed, company: { name, boardType: detected.boardType, slug: detected.slug }, note: added.note });
    }

    // ---- Chat endpoint (DESIGN.md §4): parse intent, answer with data,
    // but never write — track/draft come back as candidates the UI confirms.
    if (url.pathname === "/chat" && request.method === "POST") {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(env.RL_STRICT, request, me);
      if (limited) return limited;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      const body = (await request.json().catch(() => ({}))) as { message?: string; provider?: string; model?: string | null };
      const message = (body.message ?? "").slice(0, 500);
      if (!message.trim()) return json({ error: "message required" }, 400);
      const reqProvider = typeof body.provider === "string" ? body.provider.trim() : null;
      if (reqProvider && reqProvider !== "free" && !isProviderId(reqProvider)) {
        return json({ error: "unknown provider" }, 400);
      }
      const reqModelRaw = typeof body.model === "string" ? body.model : null;
      const reqModel = sanitizeModel(reqModelRaw);
      if (reqModelRaw && reqModelRaw.trim() && !reqModel) {
        return json({ error: "invalid model" }, 400);
      }
      const byokRow = env.BYOK_MASTER_KEY && reqProvider && reqProvider !== "free"
        ? pickProvider(await loadProviders(env.DB, me.profileId), reqProvider)
        : undefined;
      if (reqProvider && reqProvider !== "free" && env.BYOK_MASTER_KEY && !byokRow) {
        return json({ error: "provider not configured" }, 400);
      }
      let fallbackNote: string | undefined;
      const byokLabel = byokRow
        ? `${PROVIDERS[byokRow.provider].label} (${reqModel || byokRow.model || PROVIDERS[byokRow.provider].model})`
        : null;
      const parsed = await parseChatIntent(env.AI as unknown as Parameters<typeof scoreJob>[0], message, {
        byokCall: byokRow
          ? async (system, user) => {
              const apiKey = await decryptStoredKey(env.DB, env.BYOK_MASTER_KEY!, me.profileId, byokRow);
              return callByokText(byokRow.provider, apiKey, system, user, reqModel || byokRow.model);
            }
          : undefined,
        onByokError: (err) => {
          fallbackNote = `${byokLabel ?? "BYOK"} failed (${String(err instanceof Error ? err.message : err).slice(0, 80)}) — used Free`;
        },
      });
      const providerUsed =
        parsed.source === "rules"
          ? "Free · rules"
          : parsed.usedByok && byokLabel
            ? byokLabel
            : "Free";
      const chatJson = (payload: Record<string, unknown>, status = 200) =>
        json({ ...payload, providerUsed, ...(fallbackNote ? { fallbackNote } : {}) }, status);

      if (parsed.intent === "add_company") {
        if (!parsed.companyUrl) {
          return chatJson({
            reply: "Which company? Paste its careers/board URL and I'll add it.",
            intent: parsed.intent,
            parsed,
          });
        }
        const detected = await detectCompanyDeep(parsed.companyUrl);
        if (!detected) {
          return chatJson({
            reply: "I couldn't find a scrapeable board on that page — paste the careers/board URL (I detect Greenhouse, Ashby, Lever, SmartRecruiters, Workday and the big fixed career sites underneath) and I'll add it and scrape it once.",
            intent: parsed.intent,
            parsed,
            company: null,
          });
        }
        const name = parsed.companyName || detected.name;
        return chatJson({
          reply: parsed.reply || (detected.via === "careers-page"
            ? `Found the ${detected.boardType} board behind that careers page.`
            : `Found ${detected.boardType} board for ${name}.`),
          intent: parsed.intent,
          parsed,
          company: { name, url: parsed.companyUrl, boardType: detected.boardType, slug: detected.slug, supported: detected.supported },
        });
      }

      const like = (terms: string[]) =>
        terms
          .map((t) => t.replace(/[^a-z0-9äöüßàéíóúñç ]/gi, "").trim())
          .filter((t) => t.length > 1)
          .slice(0, 6);

      if (parsed.intent === "digest") {
        const latest = await env.DB.prepare(
          "SELECT markdown FROM digests WHERE profile_id = ? ORDER BY created_at DESC LIMIT 1"
        ).bind(me.profileId).first<{ markdown: string }>();
        return chatJson({ reply: parsed.reply, intent: parsed.intent, parsed, digest: latest?.markdown ?? "" });
      }

      if (parsed.intent === "pipeline") {
        const { results } = await env.DB.prepare(
          `SELECT a.id, a.job_uid, j.repost_hash AS job_hash, a.status, a.notes, a.updated_at,
                  j.title, c.name AS company
           FROM applications a
           JOIN jobs j ON j.uid = a.job_uid
           ${JOIN_COMPANY}
           WHERE a.profile_id = ?
           ORDER BY a.updated_at DESC LIMIT 50`
        ).bind(me.profileId).all<Record<string, unknown>>();
        return chatJson({ reply: parsed.reply, intent: parsed.intent, parsed, applications: results ?? [] });
      }

      const terms = like(parsed.terms);
      const where: string[] = ["j.first_seen > ?"];
      const binds: unknown[] = [Math.floor(Date.now() / 1000) - 30 * 86400];
      if (parsed.intent === "search" && parsed.level !== "senior") where.push("j.level != 'senior'");
      if (parsed.level === "senior") where.push("j.level = 'senior'");
      if (parsed.tier) {
        where.push("j.tier = ?");
        binds.push(parsed.tier);
      }
      for (const t of terms) {
        where.push("(lower(j.title) LIKE ? OR lower(c.name) LIKE ? OR lower(coalesce(j.city, '')) LIKE ?)");
        binds.push(`%${t}%`, `%${t}%`, `%${t}%`);
      }
      const { results } = await env.DB.prepare(
        `SELECT j.uid, j.repost_hash, j.title, j.tier, j.level, j.categories, j.city, j.country, j.url, j.first_seen, j.published_at,
                c.name AS company, s.fit, s.quality, s.quality_flags,
                a.id AS application_id, a.status AS application_status
         FROM jobs j
         ${JOIN_COMPANY}
         LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = ?
         LEFT JOIN applications a ON a.job_uid = j.uid AND a.profile_id = ?
         WHERE ${where.join(" AND ")}
         ORDER BY s.fit DESC NULLS LAST, j.first_seen DESC
         LIMIT ${parsed.intent === "search" ? 20 : 5}`
      ).bind(me.profileId, me.profileId, ...binds).all<Record<string, unknown>>();
      const sweJobs = (results ?? []).filter((r) => isSoftwareEngineeringRole(String(r.title ?? "")));
      return chatJson({ reply: parsed.reply, intent: parsed.intent, parsed, jobs: sweJobs });
    }

    // ---- Drafts list (generated CVs, regenerated on demand) ----
    if (url.pathname === "/drafts") {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(env.RL_READ, request, me);
      if (limited) return limited;
      const { results } = await env.DB.prepare(
        `SELECT d.id, d.job_uid, j.repost_hash AS job_hash, d.created_at, d.status AS draft_status,
                j.title, c.name AS company
         FROM drafts d
         JOIN jobs j ON j.uid = d.job_uid
         ${JOIN_COMPANY}
         WHERE d.profile_id = ?
         ORDER BY d.created_at DESC LIMIT 50`
      ).bind(me.profileId).all<Record<string, unknown>>();
      return new Response(JSON.stringify({ drafts: results ?? [] }), {
        headers: { "content-type": "application/json" },
      });
    }

    if (url.pathname === "/digest") {
      const me = await gate(request, env, url);
      if (me instanceof Response) return me;
      const limited = await enforceRateLimit(env.RL_READ, request, me);
      if (limited) return limited;
      const latest = await env.DB.prepare(
        "SELECT markdown FROM digests WHERE profile_id = ? ORDER BY created_at DESC LIMIT 1"
      ).bind(me.profileId).first<{ markdown: string }>();
      if (!latest) return new Response("no digest yet — cron runs 04:00 UTC daily", { status: 200 });
      return new Response(latest.markdown, {
        headers: { "content-type": "text/markdown; charset=utf-8" },
      });
    }
    return new Response("not found", { status: 404 });
  },
};

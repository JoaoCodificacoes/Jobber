// HTTP handlers for the CV document (base CV) and tailored drafts. index.ts
// authenticates and rate-limits; everything here works on one profile.
//
//   GET  /cv            -> { doc, report, updated_at }
//   PUT  /cv            -> save an edited doc (facts follow it)
//   POST /cv/ai         -> AI proposal for a scope (nothing saved)
//   GET  /cv.pdf        -> clean A4 PDF (Jake's layout)
//   GET  /draft/:uid    -> stored draft (built on first request)
//   POST /draft/:uid    -> (re)build the draft
//   PUT  /draft/:uid    -> save an edited draft doc
//   POST /draft/:uid/ai -> AI proposal for a scope, job-aware (nothing saved)
//   GET  /draft/:uid.pdf

import type { Env } from "../types.js";
import type { ResolvedProfile } from "../profile.js";
import { JOIN_COMPANY } from "../sql.js";
import { resolveJobKey } from "../jobs.js";
import { getOrFetchDescription } from "../descriptions.js";
import { fetchGreenhouseJobDescription } from "../fetchers/greenhouse.js";
import { loadCv, loadCvSource, saveCv, type CvRecord } from "../facts.js";
import { jobBrief, tailorSummary, type DraftContext, type TailorPatch } from "../draft.js";
import { simulateAts, tokenize } from "../match.js";
import { buildBullets, bulletRelevance, selectBullets } from "../tailor.js";
import { PROVIDERS, decryptStoredKey, editByok, isProviderId, loadProviders, pickProvider, sanitizeModel, tailorSummaryByok } from "../byok.js";
import { CV_FONT_FILES, cvFontFaceCss, docSkills, docText, renderDocHtml, sanitizeDoc, tailorDoc, type CvDoc } from "./doc.js";
import { assistPrompt, honestyCorpus, mergeAssist } from "./assist.js";

const MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

export interface CvDeps {
  recordRun(kind: string, notes: string): Promise<void>;
  renderPdf(html: string): Promise<Uint8Array>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const pdfResponse = (pdf: Uint8Array, filename: string) =>
  new Response(pdf, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${filename.replace(/[^\w.-]+/g, "_")}"`,
      "cache-control": "no-store",
    },
  });

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fileStem(doc: CvDoc, suffix?: string): string {
  const base = (doc.name || "CV").trim().replace(/\s+/g, "_");
  return `${base}_CV${suffix ? `_${suffix.replace(/\s+/g, "_")}` : ""}.pdf`;
}

// ---------------------------------------------------------------------------
// fonts for the PDF: CMU Serif from the static assets, inlined once per isolate
// ---------------------------------------------------------------------------

let fontCssCache: string | null = null;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function pdfFontCss(env: Env): Promise<string> {
  if (fontCssCache !== null) return fontCssCache;
  const data = new Map<string, string>();
  try {
    for (const f of CV_FONT_FILES) {
      const res = await env.ASSETS.fetch(new Request(`https://assets.invalid/fonts/${f.file}`));
      if (!res.ok) throw new Error(`font ${f.file}: ${res.status}`);
      data.set(f.file, `data:font/woff2;base64,${toBase64(await res.arrayBuffer())}`);
    }
    fontCssCache = cvFontFaceCss((file) => data.get(file) ?? "");
  } catch {
    fontCssCache = ""; // fall back to the serif stack; never fail a PDF over fonts
  }
  return fontCssCache;
}

// ---------------------------------------------------------------------------
// AI call (BYOK first, then the free Workers AI default)
// ---------------------------------------------------------------------------

async function runEditModel(env: Env, me: ResolvedProfile, system: string, user: string): Promise<{ text: string; provider: string }> {
  try {
    const row = env.BYOK_MASTER_KEY ? pickProvider(await loadProviders(env.DB, me.profileId), null) : undefined;
    if (row) {
      const apiKey = await decryptStoredKey(env.DB, env.BYOK_MASTER_KEY!, me.profileId, row);
      const text = await editByok(row.provider, apiKey, system, user, row.model);
      if (text) return { text, provider: PROVIDERS[row.provider].label };
    }
  } catch {
    /* fall back to the free default */
  }
  const ai = env.AI as unknown as { run(m: string, i: Record<string, unknown>): Promise<{ response?: string; choices?: { message?: { content?: string } }[] }> };
  const res = await ai.run(MODEL, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_tokens: 3000,
  });
  return { text: res.response ?? res.choices?.[0]?.message?.content ?? "", provider: "Workers AI (free)" };
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseAssistBody(body: Record<string, unknown> | null, fallback: CvDoc): { instruction: string; scope: string | null; doc: CvDoc } | Response {
  const instruction = typeof body?.instruction === "string" ? body.instruction.trim().slice(0, 600) : "";
  if (!instruction) return json({ error: "instruction required" }, 400);
  // The editor sends its current (possibly unsaved) doc so the AI edits what
  // the user sees; it is sanitized like any save.
  const doc = body?.doc ? sanitizeDoc(body.doc) : fallback;
  if (!doc) return json({ error: "invalid doc" }, 400);
  const scope = typeof body?.scope === "string" && body.scope ? body.scope : null;
  if (scope && !doc.sections.some((s) => s.id === scope)) return json({ error: "unknown section" }, 400);
  return { instruction, scope, doc };
}

// ---------------------------------------------------------------------------
// base CV
// ---------------------------------------------------------------------------

export async function handleCv(request: Request, env: Env, me: ResolvedProfile, sub: "" | "/ai" | ".pdf", deps: CvDeps): Promise<Response> {
  const cv = await loadCv(env.DB, me.profileId);
  if (sub === ".pdf") {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    if (!cv) return new Response("no CV on file — upload one in Settings", { status: 404 });
    const pdf = await deps.renderPdf(renderDocHtml(cv.doc, { fontCss: await pdfFontCss(env) }));
    await deps.recordRun("cv-pdf", `base CV PDF rendered for profile ${me.profileId}`);
    return pdfResponse(pdf, fileStem(cv.doc));
  }
  if (sub === "/ai") {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!cv) return json({ error: "no CV on file — upload one in Settings" }, 404);
    const parsed = parseAssistBody(await readJson(request), cv.doc);
    if (parsed instanceof Response) return parsed;
    const corpus = honestyCorpus(cv.doc, [await loadCvSource(env.DB, me.profileId), JSON.stringify(cv.facts)]);
    const { system, user } = assistPrompt(parsed.doc, parsed.scope, parsed.instruction);
    const { text, provider } = await runEditModel(env, me, system, user);
    const result = mergeAssist(parsed.doc, parsed.scope, text, corpus);
    await deps.recordRun("cv-ai", `base CV AI proposal for profile ${me.profileId}: ${result.changes.length} change(s), ${result.rejected.length} rejected, via ${provider}`);
    return json({ ...result, provider });
  }
  if (request.method === "GET" || request.method === "HEAD") {
    if (!cv) return json({ doc: null, report: null, updated_at: null });
    return json({ doc: cv.doc, report: cv.report, updated_at: cv.updatedAt });
  }
  if (request.method === "PUT") {
    const body = await readJson(request);
    const doc = sanitizeDoc(body?.doc);
    if (!doc) return json({ error: "invalid doc" }, 400);
    await saveCv(env.DB, me.profileId, doc, { prevFacts: cv?.facts ?? null });
    // The editor may dismiss lines the parser could not place (only removal).
    let report = cv?.report ?? null;
    if (report && Array.isArray(body?.unplaced)) {
      const keep = new Set((body.unplaced as unknown[]).filter((l): l is string => typeof l === "string"));
      report = { ...report, unplaced: report.unplaced.filter((l) => keep.has(l)) };
      await env.DB.prepare("UPDATE facts SET parse_report = ? WHERE profile_id = ?").bind(JSON.stringify(report), me.profileId).run();
    }
    return json({ ok: true, doc, report, updated_at: Math.floor(Date.now() / 1000) });
  }
  return new Response("method not allowed", { status: 405, headers: { allow: "GET, PUT" } });
}

// ---------------------------------------------------------------------------
// drafts
// ---------------------------------------------------------------------------

interface StoredTailoring {
  summary?: string;
  unsupported?: boolean;
  skills_order?: string[];
  skills_promotions?: string[];
  selected_bullets?: string[] | null;
  coverage?: { score: number; covered: string[]; missing: string[] };
  provider?: string;
}

interface DraftRow {
  id: number;
  doc_json: string | null;
  tailoring_json: string | null;
  created_at: number;
}

interface JobRow {
  board: string;
  job_id: string;
  title: string;
  city: string | null;
  country: string | null;
  company: string;
  url: string | null;
}

function parseTailoring(raw: string | null | undefined): StoredTailoring {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as StoredTailoring;
  } catch {
    return {};
  }
}

async function jobContext(env: Env, me: ResolvedProfile, key: { uid: string; repost_hash: string }, job: JobRow): Promise<DraftContext> {
  const location = `${job.city ?? ""} ${job.country ?? ""}`.trim() || "Europe";
  const description = await getOrFetchDescription(env.DB, job.board, job.job_id, fetchGreenhouseJobDescription);
  const scoreRow = await env.DB.prepare("SELECT match_json FROM scores WHERE job_hash = ? AND profile_id = ?")
    .bind(key.repost_hash, me.profileId)
    .first<{ match_json: string | null }>();
  let requirements: string[] = [];
  try {
    const parsed = scoreRow?.match_json ? JSON.parse(scoreRow.match_json) : null;
    if (Array.isArray(parsed)) requirements = parsed.map((r) => String(r?.req ?? "")).filter(Boolean);
  } catch {
    /* legacy row: no requirements */
  }
  return { company: job.company, title: job.title, location, description, requirements };
}

function coverageOf(doc: CvDoc, ctx: DraftContext) {
  return simulateAts(docText(doc), `${ctx.title} ${ctx.description ?? ""}`, ctx.requirements ?? []);
}

async function storeDraft(env: Env, me: ResolvedProfile, key: { uid: string; repost_hash: string }, doc: CvDoc, tailoring: StoredTailoring, factsRoot: string): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const ins = await env.DB.prepare(
    "INSERT INTO drafts (profile_id, job_uid, job_hash, status, html, doc_json, tailoring_json, facts_root, created_at) VALUES (?, ?, ?, 'drafted', ?, ?, ?, ?, ?)"
  )
    .bind(me.profileId, key.uid, key.repost_hash, renderDocHtml(doc), JSON.stringify(doc), JSON.stringify(tailoring), factsRoot, now)
    .run();
  const id = Number(ins.meta.last_row_id);
  // Keep only the latest draft per job so history does not accumulate.
  await env.DB.prepare("DELETE FROM drafts WHERE profile_id = ? AND job_uid = ? AND id <> ?").bind(me.profileId, key.uid, id).run();
  // First draft for an untracked/'interested' job moves it to 'drafted'.
  const appRow = await env.DB.prepare("SELECT id, status FROM applications WHERE profile_id = ? AND job_uid = ?")
    .bind(me.profileId, key.uid)
    .first<{ id: number; status: string }>();
  if (!appRow || appRow.status === "interested") {
    let appId = appRow?.id;
    if (appRow) {
      await env.DB.prepare("UPDATE applications SET status = 'drafted', updated_at = ? WHERE id = ?").bind(now, appId).run();
    } else {
      await env.DB.prepare(
        "INSERT INTO applications (profile_id, job_uid, job_hash, status, updated_at) VALUES (?, ?, ?, 'drafted', ?) ON CONFLICT(profile_id, job_uid) DO NOTHING"
      )
        .bind(me.profileId, key.uid, key.repost_hash, now)
        .run();
      appId = (await env.DB.prepare("SELECT id FROM applications WHERE profile_id = ? AND job_uid = ?").bind(me.profileId, key.uid).first<{ id: number }>())?.id;
    }
    if (appId) await env.DB.prepare("INSERT INTO application_events (application_id, status, at) VALUES (?, 'drafted', ?)").bind(appId, now).run();
  }
  return id;
}

/** Builds a tailored draft: one small AI call (summary + skill order) + local bullet selection. */
async function buildDraft(
  env: Env,
  me: ResolvedProfile,
  cv: CvRecord,
  key: { uid: string; repost_hash: string },
  ctx: DraftContext,
  reqProvider: string | null,
  reqModel: string | null,
  deps: CvDeps
): Promise<{ doc: CvDoc; tailoring: StoredTailoring } | Response> {
  let patch: TailorPatch = { summary: "", unsupported: false, skills_order: [], skills_promotions: [] };
  let providerUsed = "Workers AI (free)";
  let byokError: string | null = null;
  const byokRow = env.BYOK_MASTER_KEY && reqProvider !== "free" ? pickProvider(await loadProviders(env.DB, me.profileId), reqProvider) : undefined;
  if (reqProvider && reqProvider !== "free" && env.BYOK_MASTER_KEY && !byokRow) return new Response("provider not configured", { status: 400 });
  if (byokRow) {
    try {
      const apiKey = await decryptStoredKey(env.DB, env.BYOK_MASTER_KEY!, me.profileId, byokRow);
      const model = reqModel || byokRow.model;
      patch = await tailorSummaryByok(byokRow.provider, apiKey, cv.doc, ctx, model);
      providerUsed = `${PROVIDERS[byokRow.provider].label} (${model || PROVIDERS[byokRow.provider].model})`;
    } catch (err) {
      byokError = String(err instanceof Error ? err.message : err).slice(0, 120);
    }
  }
  if (!patch.summary) patch = await tailorSummary(env.AI as unknown as Parameters<typeof tailorSummary>[0], cv.doc, ctx);

  // Facts-constrained skills patch: only items already on the CV may move.
  const known = new Set(docSkills(cv.doc).map((k) => k.toLowerCase()));
  const skillsOrder = patch.skills_order.filter((s) => known.has(s.toLowerCase()));

  // Coverage optimizer (no AI): below 85% ATS coverage pick a budgeted
  // maximum-coverage bullet set from the CV's own bullets.
  const requirements = ctx.requirements ?? [];
  const jd = `${ctx.title} ${ctx.description ?? ""}`;
  let coverage = coverageOf(tailorDoc(cv.doc, { summary: patch.summary, skillsOrder }), ctx);
  let selected: string[] | null = null;
  if (coverage.score < 85 && requirements.length > 0) {
    const universe = [...new Set([...requirements, ...tokenize(jd).filter((t) => t.length >= 3)])];
    const all = buildBullets(cv.facts, universe);
    const relevance = bulletRelevance(jd, cv.facts);
    for (const budget of [24, 30, 36]) {
      const picked = selectBullets(all, budget, relevance).map((b) => b.text);
      const candidate = coverageOf(tailorDoc(cv.doc, { summary: patch.summary, skillsOrder, selectedBullets: new Set(picked) }), ctx);
      if (candidate.score > coverage.score) {
        coverage = candidate;
        selected = picked;
      }
      if (coverage.score >= 85) break;
    }
  }
  const doc = tailorDoc(cv.doc, { summary: patch.summary, skillsOrder, selectedBullets: selected ? new Set(selected) : null });
  const coverageNote = requirements.length ? `${coverage.covered.length}/${coverage.covered.length + coverage.missing.length} JD keywords covered` : "";
  await deps.recordRun(
    "draft",
    `draft for ${ctx.company}: ${ctx.title} via ${providerUsed}${byokError ? ` (BYOK failed: ${byokError}; fell back)` : ""}${patch.unsupported ? " (some claims could not be sourced from facts)" : ""}${coverageNote ? ` (${coverageNote})` : ""}`
  );
  return {
    doc,
    tailoring: {
      summary: patch.summary,
      unsupported: patch.unsupported,
      skills_order: skillsOrder,
      skills_promotions: patch.skills_promotions,
      selected_bullets: selected,
      coverage,
      provider: providerUsed,
    },
  };
}

function draftPayload(uid: string, job: JobRow, doc: CvDoc, t: StoredTailoring, createdAt: number) {
  return {
    uid,
    job: { title: job.title, company: job.company, url: job.url },
    doc,
    coverage: t.coverage ?? null,
    unsupported: Boolean(t.unsupported),
    provider: t.provider ?? null,
    created_at: createdAt,
  };
}

export async function handleDraft(
  request: Request,
  env: Env,
  me: ResolvedProfile,
  rawKey: string,
  sub: "" | "/ai" | ".pdf",
  url: URL,
  deps: CvDeps & { strictLimit(): Promise<Response | null> }
): Promise<Response> {
  const key = await resolveJobKey(env.DB, rawKey);
  if (!key) return new Response("job not found", { status: 404 });
  const job = await env.DB.prepare(
    `SELECT j.board, j.job_id, j.title, j.city, j.country, j.url, c.name AS company FROM jobs j ${JOIN_COMPANY} WHERE j.uid = ?`
  )
    .bind(key.uid)
    .first<JobRow>();
  if (!job) return new Response("job not found", { status: 404 });
  const cv = await loadCv(env.DB, me.profileId);
  if (!cv) return json({ error: "no CV on file — upload your CV in Settings first" }, 404);

  const stored = await env.DB.prepare("SELECT id, doc_json, tailoring_json, created_at FROM drafts WHERE profile_id = ? AND job_uid = ? ORDER BY id DESC LIMIT 1")
    .bind(me.profileId, key.uid)
    .first<DraftRow>();
  const storedDoc = (): CvDoc | null => {
    if (!stored) return null;
    if (stored.doc_json) {
      try {
        const d = sanitizeDoc(JSON.parse(stored.doc_json));
        if (d) return d;
      } catch {
        /* rebuild below */
      }
    }
    // Drafts from before the document model: rebuild from the CV + stored tailoring.
    const t = parseTailoring(stored.tailoring_json);
    return tailorDoc(cv.doc, { summary: t.summary, skillsOrder: t.skills_order, selectedBullets: t.selected_bullets ? new Set(t.selected_bullets) : null });
  };

  if (sub === ".pdf") {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    let doc = storedDoc();
    if (!doc) {
      const built = await buildDraft(env, me, cv, key, await jobContext(env, me, key, job), null, null, deps);
      if (built instanceof Response) return built;
      await storeDraft(env, me, key, built.doc, built.tailoring, await sha256Hex(JSON.stringify(cv.facts)));
      doc = built.doc;
    }
    const pdf = await deps.renderPdf(renderDocHtml(doc, { fontCss: await pdfFontCss(env) }));
    return pdfResponse(pdf, fileStem(doc, job.company));
  }

  if (sub === "/ai") {
    if (request.method !== "POST") return new Response("method not allowed", { status: 405, headers: { allow: "POST" } });
    const current = storedDoc() ?? cv.doc;
    const parsed = parseAssistBody(await readJson(request), current);
    if (parsed instanceof Response) return parsed;
    const ctx = await jobContext(env, me, key, job);
    const corpus = honestyCorpus(cv.doc, [await loadCvSource(env.DB, me.profileId), JSON.stringify(cv.facts)]);
    const { system, user } = assistPrompt(parsed.doc, parsed.scope, parsed.instruction, { title: job.title, company: job.company, brief: jobBrief(ctx) });
    const { text, provider } = await runEditModel(env, me, system, user);
    const result = mergeAssist(parsed.doc, parsed.scope, text, corpus);
    await deps.recordRun("draft-ai", `draft AI proposal for ${job.company}: ${result.changes.length} change(s), ${result.rejected.length} rejected, via ${provider}`);
    return json({ ...result, provider, coverage: coverageOf(result.doc, ctx) });
  }

  if (request.method === "PUT") {
    if (!stored) return json({ error: "no draft yet — build it first" }, 404);
    const body = await readJson(request);
    const doc = sanitizeDoc(body?.doc);
    if (!doc) return json({ error: "invalid doc" }, 400);
    const t = parseTailoring(stored.tailoring_json);
    const ctx = await jobContext(env, me, key, job);
    const coverage = coverageOf(doc, ctx);
    const summary = doc.sections.find((s) => s.kind === "summary")?.text ?? t.summary;
    const tailoring: StoredTailoring = { ...t, summary, coverage, unsupported: false };
    await env.DB.prepare("UPDATE drafts SET html = ?, doc_json = ?, tailoring_json = ? WHERE id = ?")
      .bind(renderDocHtml(doc), JSON.stringify(doc), JSON.stringify(tailoring), stored.id)
      .run();
    return json(draftPayload(key.uid, job, doc, tailoring, stored.created_at));
  }

  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD, POST, PUT" } });
  }
  // GET serves the stored draft; the AI runs when none exists yet or on an
  // explicit POST (regenerate).
  if (request.method !== "POST" && stored) {
    return json(draftPayload(key.uid, job, storedDoc()!, parseTailoring(stored.tailoring_json), stored.created_at));
  }
  const limited = await deps.strictLimit();
  if (limited) return limited;
  const reqProvider = url.searchParams.get("provider");
  if (reqProvider && reqProvider !== "free" && !isProviderId(reqProvider)) return new Response("unknown provider", { status: 400 });
  const reqModelRaw = url.searchParams.get("model");
  const reqModel = sanitizeModel(reqModelRaw);
  if (reqModelRaw && reqModelRaw.trim() && !reqModel) return new Response("invalid model", { status: 400 });
  const built = await buildDraft(env, me, cv, key, await jobContext(env, me, key, job), reqProvider, reqModel, deps);
  if (built instanceof Response) return built;
  await storeDraft(env, me, key, built.doc, built.tailoring, await sha256Hex(JSON.stringify(cv.facts)));
  return json(draftPayload(key.uid, job, built.doc, built.tailoring, Math.floor(Date.now() / 1000)));
}

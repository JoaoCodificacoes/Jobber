// MCP endpoint (POST /mcp): Model Context Protocol over Streamable HTTP,
// hand-rolled JSON-RPC 2.0 — no new dependencies, matching the codebase's
// no-deps style (auth.ts does the same for Clerk JWTs).
//
// Auth, in order:
// 1. Clerk OAuth access token (the normal MCP connection: login + consent,
//    no pasted token). Clerk is the authorization server; discovery is via
//    /.well-known/oauth-protected-resource/mcp (RFC 9728) and the 401
//    WWW-Authenticate challenge below. The token's `aud` must be this
//    endpoint's canonical URL and its scope must include "profile"; it then
//    resolves to that user's own profile exactly like the UI routes.
// 2. Clerk session JWT (no aud/scope claims), same profile resolution.
//    A JWT that DOES carry an aud is treated as an OAuth token and must
//    pass the audience/scope check — never falls through to this path.
// 3. Dedicated MCP_TOKEN secret (Bearer) as fallback: owner profile
//    (profileId 1), NOT admin, not accepted on any other route.
// The legacy DIGEST_TOKEN is deliberately NOT accepted here (it is broader:
// admin + every route), and MCP_TOKEN is not accepted elsewhere
// (authorize() in auth.ts knows nothing about it).
// Unauthenticated/invalid -> 401 + WWW-Authenticate challenge so MCP clients
// can discover OAuth (unlike gate() in index.ts, which 404s; nothing else
// depends on /mcp being invisible).
//
// Confirm-before-act, enforced server-side: every write tool takes
// `confirm: boolean`. When confirm is not exactly true the tool performs NO
// write and returns { requires_confirmation: true, preview: {...} } with the
// resolved job/company names, so the calling agent must show the user what
// would change and re-call with confirm: true. This mirrors the chat UI,
// which only ever proposes track/draft/add-company actions.

import { timingSafeEqualStr, verifyClerkJwt, verifyClerkOAuthToken } from "./auth.js";
import { STATUSES, type DetectedCompany, type TrackStatus } from "./chat.js";
import { isSoftwareEngineeringRole } from "./categories.js";
import { resolveJobKey } from "./jobs.js";
import { loadProfileConfig, resolveProfile, OWNER_PROFILE_ID, type ResolvedProfile } from "./profile.js";
import { JOIN_COMPANY } from "./sql.js";
import type { Env } from "./types.js";

export const MCP_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
const LATEST_PROTOCOL = MCP_PROTOCOL_VERSIONS[0];

/** Scopes advertised in protected-resource metadata. */
export const MCP_SCOPES_SUPPORTED = ["profile", "email", "offline_access"] as const;
/** Scopes an OAuth access token must carry to call tools. */
export const MCP_REQUIRED_SCOPES = ["profile"] as const;
/** Scopes named in the 401 challenge (offline_access so clients get a refresh token). */
const MCP_CHALLENGE_SCOPES = "profile offline_access";

/** Canonical MCP resource URL for this request's origin (no hardcoded host). */
export function mcpResourceUrl(request: Request): string {
  return new URL("/mcp", request.url).toString();
}

/** RFC 9728 metadata URL for this request's origin. */
export function mcpResourceMetadataUrl(request: Request): string {
  return new URL("/.well-known/oauth-protected-resource/mcp", request.url).toString();
}

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-expose-headers": "WWW-Authenticate",
} as const;

/**
 * RFC 9728 protected-resource metadata, served at
 * /.well-known/oauth-protected-resource/mcp (and the bare
 * /.well-known/oauth-protected-resource for clients that try that first).
 * Names Clerk as the authorization server so MCP clients can run the normal
 * OAuth login + consent flow. Public by design; 404 only when Clerk is not
 * configured at all (then there is no authorization server to name).
 */
export function handleMcpResourceMetadata(request: Request, env: Env): Response {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD, OPTIONS" } });
  }
  if (!env.CLERK_FAPI_HOST) return new Response("not found", { status: 404 });
  const body = {
    resource: mcpResourceUrl(request),
    authorization_servers: [`https://${env.CLERK_FAPI_HOST}`],
    scopes_supported: [...MCP_SCOPES_SUPPORTED],
    bearer_methods_supported: ["header"],
    resource_name: "Jobber",
  };
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=3600", ...CORS_HEADERS },
  });
}

/**
 * Passthrough of Clerk's authorization-server metadata at
 * /.well-known/oauth-authorization-server on this host, for clients that
 * look for it on the resource host instead of following the RFC 9728
 * pointer. Fixed upstream (the configured Clerk FAPI host, no user input),
 * so this cannot be turned into an open proxy.
 */
export async function handleMcpAuthServerMetadata(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD, OPTIONS" } });
  }
  if (!env.CLERK_FAPI_HOST) return new Response("not found", { status: 404 });
  let upstream: Response;
  try {
    upstream = await fetch(`https://${env.CLERK_FAPI_HOST}/.well-known/oauth-authorization-server`);
  } catch {
    return new Response(JSON.stringify({ error: "authorization server metadata unavailable" }), {
      status: 502,
      headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS_HEADERS },
    });
  }
  if (!upstream.ok) {
    return new Response(JSON.stringify({ error: "authorization server metadata unavailable" }), {
      status: 502,
      headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS_HEADERS },
    });
  }
  const body = await upstream.text();
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=3600", ...CORS_HEADERS },
  });
}

/** 401 challenge that starts MCP OAuth discovery (RFC 9728 §5.1). */
function mcpUnauthorized(request: Request, tokenPresented: boolean): Response {
  const challenge =
    `Bearer resource_metadata="${mcpResourceMetadataUrl(request)}", scope="${MCP_CHALLENGE_SCOPES}"` +
    (tokenPresented ? `, error="invalid_token"` : "");
  return new Response(JSON.stringify({ error: tokenPresented ? "invalid_token" : "unauthorized" }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "www-authenticate": challenge,
      ...CORS_HEADERS,
    },
  });
}

export interface McpDeps {
  recordRun(kind: string, notes: string): Promise<void>;
  /** Rate-limit gate; kind "read" -> RL_READ, "write" -> RL_STRICT. */
  rateLimit(kind: "read" | "write", request: Request, me: ResolvedProfile): Promise<Response | null>;
  /** Classify a careers/board URL (network fetch; no writes). */
  detectCompany(url: string): Promise<DetectedCompany | null>;
  /** Upsert the company row and run a one-off scrape. Only called post-confirm. */
  addCompany(detected: DetectedCompany, name: string): Promise<{ companyId: number; existed: boolean; note: string; error?: string }>;
  /**
   * Generate (or regenerate) the tailored CV draft for a job via the existing
   * draft handler. Returns a summary only — never the CV document itself.
   * Only called post-confirm.
   */
  createDraft(me: ResolvedProfile, jobUid: string): Promise<Record<string, unknown>>;
}

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: JsonRpcId;
  method?: unknown;
  params?: unknown;
}

const WRITE_TOOLS = new Set(["track_application", "update_application_status", "add_company", "create_draft"]);

const CONFIRM_PROP = {
  type: "boolean",
  description:
    "Must be true to perform the write. When omitted/false the tool writes nothing and returns a preview (requires_confirmation) to show the user first.",
} as const;

const STATUS_PROP = {
  type: "string",
  enum: [...STATUSES],
  description: "Application status.",
} as const;

export const MCP_TOOLS = [
  {
    name: "search_jobs",
    description:
      "Search scraped engineering jobs scored against the owner's profile, best fit first. Returns job_uid values usable with the write tools.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Free text matched against title, company, city and country." },
        tier: { type: "string", enum: ["A", "B", "C"], description: "Location tier (A: PT/remote-EU, B: IE/GB/NL, C: rest of Europe)." },
        level: {
          type: "string",
          enum: ["junior", "mid", "senior"],
          description: "'junior' means not-senior (includes unclassified), matching the UI; 'mid'/'senior' are exact.",
        },
        min_fit: { type: "number", description: "Minimum profile fit score (0-100); unscored jobs are excluded." },
        limit: { type: "number", description: "Max results (default 20, capped at 50)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_digest",
    description: "Latest tiered job digest (markdown) for the profile.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_applications",
    description: "Tracked applications for the profile, optionally filtered by status.",
    inputSchema: {
      type: "object",
      properties: { status: STATUS_PROP },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_drafts",
    description: "Tailored CV drafts generated so far (metadata only, no CV content).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_profile",
    description: "The search-profile config (query, roles, levels, tiers, dealbreakers). Never returns CV facts or other personal data.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "track_application",
    description:
      "Track a job in the application pipeline (or update its status if already tracked). Confirm-before-act: call without confirm to preview, then re-call with confirm:true after the user agrees. Never submits an application — the user always presses Submit.",
    inputSchema: {
      type: "object",
      properties: {
        job_uid: { type: "string", description: "Stable job key from search_jobs (a repost_hash is also accepted)." },
        status: { ...STATUS_PROP, description: "Status to set (default 'interested')." },
        notes: { type: "string", description: "Optional notes; omitted keeps existing notes." },
        confirm: CONFIRM_PROP,
      },
      required: ["job_uid"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "update_application_status",
    description:
      "Change the status (and optionally notes) of a tracked application by id. Confirm-before-act: call without confirm to preview, then re-call with confirm:true after the user agrees.",
    inputSchema: {
      type: "object",
      properties: {
        application_id: { type: "number", description: "Application id from list_applications." },
        status: STATUS_PROP,
        notes: { type: "string", description: "Optional notes; omitted keeps existing notes." },
        confirm: CONFIRM_PROP,
      },
      required: ["application_id", "status"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "add_company",
    description:
      "Add a company's job board to the daily scrape and scrape it once immediately. Confirm-before-act: call without confirm to preview the detected board, then re-call with confirm:true after the user agrees.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Careers/board URL (Greenhouse, Ashby, Lever, SmartRecruiters, Workday, or a big-tech careers site)." },
        name: { type: "string", description: "Optional display name; derived from the board when omitted." },
        confirm: CONFIRM_PROP,
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "create_draft",
    description:
      "Generate a tailored CV draft for a job (one AI call; also moves an untracked/'interested' application to 'drafted'). Confirm-before-act: call without confirm to preview, then re-call with confirm:true after the user agrees. Returns a summary, never the CV document.",
    inputSchema: {
      type: "object",
      properties: {
        job_uid: { type: "string", description: "Stable job key from search_jobs (a repost_hash is also accepted)." },
        confirm: CONFIRM_PROP,
      },
      required: ["job_uid"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
] as const;

function rpcError(id: JsonRpcId, code: number, message: string, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** Tool-level result: structuredContent for machines, JSON text for clients that only render content. */
function toolOk(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: false,
  };
}

function toolErr(message: string) {
  return {
    content: [{ type: "text", text: message }],
    structuredContent: { error: message },
    isError: true,
  };
}

const isStatus = (v: unknown): v is TrackStatus =>
  typeof v === "string" && (STATUSES as readonly string[]).includes(v);

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * MCP auth. Clerk OAuth access token (aud = this endpoint, scope includes
 * "profile") -> that user's profile. Clerk session JWT (no aud) -> same
 * resolution as the UI. Bearer MCP_TOKEN -> owner profile, non-admin
 * (fallback). DIGEST_TOKEN is rejected here on purpose; MCP_TOKEN is
 * rejected everywhere else because authorize() never sees it.
 */
export async function authorizeMcp(request: Request, env: Env): Promise<ResolvedProfile | null> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  if (env.MCP_TOKEN && (await timingSafeEqualStr(token, env.MCP_TOKEN))) {
    return { profileId: OWNER_PROFILE_ID, userId: null, isAdmin: false };
  }
  if (env.CLERK_FAPI_HOST) {
    // OAuth first: a token minted for another audience must be rejected
    // outright, so only fall through to the session-JWT path when the token
    // carries no aud claim at all (verifyClerkJwt surfaces it).
    const oauth = await verifyClerkOAuthToken(
      token,
      env.CLERK_FAPI_HOST,
      mcpResourceUrl(request),
      MCP_REQUIRED_SCOPES
    );
    if (oauth.ok) return resolveProfile(env, { via: "clerk", userId: oauth.userId });
    const session = await verifyClerkJwt(token, env.CLERK_FAPI_HOST, env.CLERK_AUTHORIZED_PARTIES);
    // Session JWTs carry neither aud nor scope; anything with either claim
    // is an OAuth token and must have passed the check above.
    if (session.ok && session.aud === undefined && session.scopes === undefined) {
      return resolveProfile(env, { via: "clerk", userId: session.userId });
    }
  }
  return null;
}

interface JobSummary {
  uid: string;
  repost_hash: string;
  title: string;
  company: string;
  tier: string;
  city: string | null;
  country: string | null;
  url: string;
}

async function jobSummary(env: Env, uid: string): Promise<JobSummary | null> {
  return env.DB.prepare(
    `SELECT j.uid, j.repost_hash, j.title, c.name AS company, j.tier, j.city, j.country, j.url
     FROM jobs j ${JOIN_COMPANY} WHERE j.uid = ?`
  )
    .bind(uid)
    .first<JobSummary>();
}

async function searchJobs(env: Env, me: ResolvedProfile, args: Record<string, unknown>) {
  const tier = typeof args.tier === "string" ? args.tier.toUpperCase() : null;
  if (tier && !["A", "B", "C"].includes(tier)) return toolErr("tier must be A, B or C");
  const level = typeof args.level === "string" ? args.level.toLowerCase() : null;
  if (level && !["junior", "mid", "senior"].includes(level)) return toolErr("level must be junior, mid or senior");
  const minFit = typeof args.min_fit === "number" && Number.isFinite(args.min_fit) ? args.min_fit : null;
  const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit)) || 20));
  const qRaw = typeof args.q === "string" ? args.q.trim() : "";
  const q = qRaw ? "%" + qRaw.replace(/[\\%_]/g, (m) => "\\" + m) + "%" : null;

  const where: string[] = ["j.categories LIKE '%\"Engineering\"%'"];
  const binds: unknown[] = [me.profileId, me.profileId];
  if (tier) { where.push("j.tier = ?"); binds.push(tier); }
  if (level === "junior") where.push("(j.level IS NULL OR j.level != 'senior')");
  else if (level) { where.push("j.level = ?"); binds.push(level); }
  if (minFit != null) { where.push("s.fit >= ?"); binds.push(minFit); }
  if (q) {
    where.push("(j.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR j.city LIKE ? ESCAPE '\\' OR j.country LIKE ? ESCAPE '\\')");
    binds.push(q, q, q, q);
  }
  const { results } = await env.DB.prepare(
    `SELECT j.uid AS job_uid, j.title, c.name AS company, j.tier, j.level, j.city, j.country, j.url,
            j.first_seen, j.published_at, s.fit, s.quality, s.quality_flags,
            a.id AS application_id, a.status AS application_status
     FROM jobs j
     ${JOIN_COMPANY}
     LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = ?
     LEFT JOIN applications a ON a.job_uid = j.uid AND a.profile_id = ?
     WHERE ${where.join(" AND ")}
     ORDER BY s.fit DESC NULLS LAST, j.first_seen DESC
     LIMIT ?`
  )
    .bind(...binds, limit)
    .all<Record<string, unknown>>();
  const jobs = (results ?? []).filter((r) => isSoftwareEngineeringRole(String(r.title ?? "")));
  return toolOk({ jobs, count: jobs.length });
}

async function listApplications(env: Env, me: ResolvedProfile, args: Record<string, unknown>) {
  if (args.status !== undefined && !isStatus(args.status)) {
    return toolErr(`invalid status; expected one of ${STATUSES.join(", ")}`);
  }
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.job_uid, a.status, a.notes, a.applied_at, a.updated_at,
            j.title, c.name AS company, j.tier, j.city, j.country, j.url, s.fit, s.quality
     FROM applications a
     JOIN jobs j ON j.uid = a.job_uid
     ${JOIN_COMPANY}
     LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = ?1
     WHERE a.profile_id = ?1 ${args.status ? "AND a.status = ?2" : ""}
     ORDER BY a.updated_at DESC LIMIT 200`
  )
    .bind(me.profileId, ...(args.status ? [args.status] : []))
    .all<Record<string, unknown>>();
  return toolOk({ applications: results ?? [] });
}

async function trackApplication(env: Env, me: ResolvedProfile, args: Record<string, unknown>, deps: McpDeps) {
  if (args.status !== undefined && !isStatus(args.status)) {
    return toolErr(`invalid status; expected one of ${STATUSES.join(", ")}`);
  }
  const key = typeof args.job_uid === "string" ? args.job_uid.trim() : "";
  if (!key) return toolErr("job_uid required");
  const jobKey = await resolveJobKey(env.DB, key);
  if (!jobKey) return toolErr("job not found");
  const job = await jobSummary(env, jobKey.uid);
  const status: TrackStatus = isStatus(args.status) ? args.status : "interested";
  const notes = typeof args.notes === "string" ? args.notes.slice(0, 2000) : null;
  const existing = await env.DB.prepare(
    "SELECT id, status, notes FROM applications WHERE profile_id = ? AND job_uid = ?"
  )
    .bind(me.profileId, jobKey.uid)
    .first<{ id: number; status: string; notes: string | null }>();

  const preview = {
    action: existing ? "update_application" : "track_application",
    job: job ? { job_uid: job.uid, title: job.title, company: job.company, tier: job.tier, url: job.url } : { job_uid: jobKey.uid },
    application_id: existing?.id ?? null,
    current_status: existing?.status ?? null,
    new_status: status,
    notes: notes ?? existing?.notes ?? null,
  };
  if (args.confirm !== true) return toolOk({ requires_confirmation: true, preview });

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO applications (profile_id, job_uid, job_hash, status, notes, applied_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, job_uid) DO UPDATE SET
       status = excluded.status, notes = COALESCE(excluded.notes, applications.notes),
       applied_at = CASE WHEN excluded.status = 'applied' AND applications.applied_at IS NULL THEN excluded.updated_at ELSE applications.applied_at END,
       updated_at = excluded.updated_at`
  )
    .bind(me.profileId, jobKey.uid, jobKey.repost_hash, status, notes, status === "applied" ? now : null, now)
    .run();
  const row = await env.DB.prepare("SELECT id FROM applications WHERE profile_id = ? AND job_uid = ?")
    .bind(me.profileId, jobKey.uid)
    .first<{ id: number }>();
  await env.DB.prepare("INSERT INTO application_events (application_id, status, at) VALUES (?, ?, ?)")
    .bind(row!.id, status, now)
    .run();
  await deps.recordRun("application", `mcp: tracked ${jobKey.uid.slice(0, 60)} -> ${status}`);
  return toolOk({ ...preview, ok: true, application_id: row!.id });
}

async function updateApplicationStatus(env: Env, me: ResolvedProfile, args: Record<string, unknown>, deps: McpDeps) {
  if (!isStatus(args.status)) return toolErr(`invalid status; expected one of ${STATUSES.join(", ")}`);
  const id = Math.floor(Number(args.application_id));
  if (!Number.isFinite(id) || id <= 0) return toolErr("application_id required");
  const notes = typeof args.notes === "string" ? args.notes.slice(0, 2000) : null;
  const existing = await env.DB.prepare(
    `SELECT a.id, a.job_uid, a.status, a.notes, j.title, c.name AS company
     FROM applications a JOIN jobs j ON j.uid = a.job_uid ${JOIN_COMPANY}
     WHERE a.id = ? AND a.profile_id = ?`
  )
    .bind(id, me.profileId)
    .first<{ id: number; job_uid: string; status: string; notes: string | null; title: string; company: string }>();
  if (!existing) return toolErr("application not found");

  const preview = {
    action: "update_application_status",
    application_id: existing.id,
    job: { job_uid: existing.job_uid, title: existing.title, company: existing.company },
    current_status: existing.status,
    new_status: args.status,
    notes: notes ?? existing.notes,
  };
  if (args.confirm !== true) return toolOk({ requires_confirmation: true, preview });

  const now = Math.floor(Date.now() / 1000);
  const upd = await env.DB.prepare(
    `UPDATE applications SET status = ?, notes = COALESCE(?, notes),
     applied_at = CASE WHEN ? = 'applied' AND applied_at IS NULL THEN ? ELSE applied_at END,
     updated_at = ? WHERE id = ? AND profile_id = ?`
  )
    .bind(args.status, notes, args.status, now, now, id, me.profileId)
    .run();
  if (!upd.meta.changes) return toolErr("application not found");
  await env.DB.prepare("INSERT INTO application_events (application_id, status, at) VALUES (?, ?, ?)")
    .bind(id, args.status, now)
    .run();
  await deps.recordRun("application", `mcp: app ${id} -> ${args.status}`);
  return toolOk({ ok: true, ...preview });
}

async function addCompanyTool(env: Env, args: Record<string, unknown>, deps: McpDeps) {
  const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
  if (!/^https?:\/\//i.test(rawUrl)) return toolErr("valid company/board URL required");
  const detected = await deps.detectCompany(rawUrl).catch(() => null);
  if (!detected) {
    return toolErr(
      "no scrapeable board found — paste a careers/board URL (Greenhouse, Ashby, Lever, SmartRecruiters, Workday, or Amazon/Microsoft/Netflix/Google/Apple/Meta/JetBrains careers sites)"
    );
  }
  const name = (typeof args.name === "string" && args.name.trim() ? args.name.trim() : detected.name).slice(0, 80);
  const existing = await env.DB.prepare("SELECT id, name, active FROM companies WHERE board_type = ? AND slug = ?")
    .bind(detected.boardType, detected.slug)
    .first<{ id: number; name: string; active: number }>();
  const preview = {
    action: "add_company",
    company: { name, board_type: detected.boardType, slug: detected.slug, url: rawUrl, supported: detected.supported },
    already_tracked: Boolean(existing),
    existing_company_id: existing?.id ?? null,
    effect: existing
      ? "reactivates the board and runs a one-off scrape now"
      : "adds the board to the daily scrape and runs a one-off scrape now",
  };
  if (args.confirm !== true) return toolOk({ requires_confirmation: true, preview });
  const added = await deps.addCompany(detected, name);
  return toolOk({
    ok: !added.error,
    company_id: added.companyId,
    existed: added.existed,
    note: added.note || undefined,
    error: added.error,
    ...preview,
  });
}

async function createDraftTool(env: Env, me: ResolvedProfile, args: Record<string, unknown>, deps: McpDeps) {
  const key = typeof args.job_uid === "string" ? args.job_uid.trim() : "";
  if (!key) return toolErr("job_uid required");
  const jobKey = await resolveJobKey(env.DB, key);
  if (!jobKey) return toolErr("job not found");
  const job = await jobSummary(env, jobKey.uid);
  const [draft, app] = await Promise.all([
    env.DB.prepare("SELECT id, created_at FROM drafts WHERE profile_id = ? AND job_uid = ? ORDER BY id DESC LIMIT 1")
      .bind(me.profileId, jobKey.uid)
      .first<{ id: number; created_at: number }>(),
    env.DB.prepare("SELECT id, status FROM applications WHERE profile_id = ? AND job_uid = ?")
      .bind(me.profileId, jobKey.uid)
      .first<{ id: number; status: string }>(),
  ]);
  const preview = {
    action: "create_draft",
    job: job ? { job_uid: job.uid, title: job.title, company: job.company, url: job.url } : { job_uid: jobKey.uid },
    existing_draft_id: draft?.id ?? null,
    current_application_status: app?.status ?? null,
    effect:
      "generates a tailored CV draft (one AI call, replaces the previous draft for this job)" +
      (!app || app.status === "interested" ? " and moves the application to 'drafted'" : ""),
  };
  if (args.confirm !== true) return toolOk({ requires_confirmation: true, preview });
  const summary = await deps.createDraft(me, jobKey.uid);
  return toolOk({ ok: true, ...preview, draft: summary });
}

async function callTool(
  env: Env,
  me: ResolvedProfile,
  name: string,
  args: Record<string, unknown>,
  deps: McpDeps
) {
  switch (name) {
    case "search_jobs":
      return searchJobs(env, me, args);
    case "get_digest": {
      const latest = await env.DB.prepare(
        "SELECT markdown, created_at FROM digests WHERE profile_id = ? ORDER BY created_at DESC LIMIT 1"
      )
        .bind(me.profileId)
        .first<{ markdown: string; created_at: number }>();
      return toolOk({
        markdown: latest?.markdown ?? "",
        created_at: latest?.created_at ?? null,
        note: latest ? undefined : "no digest yet — cron runs 04:00 UTC daily",
      });
    }
    case "list_applications":
      return listApplications(env, me, args);
    case "list_drafts": {
      const { results } = await env.DB.prepare(
        `SELECT d.id, d.job_uid, d.created_at, d.status AS draft_status, j.title, c.name AS company
         FROM drafts d JOIN jobs j ON j.uid = d.job_uid ${JOIN_COMPANY}
         WHERE d.profile_id = ? ORDER BY d.created_at DESC LIMIT 50`
      )
        .bind(me.profileId)
        .all<Record<string, unknown>>();
      return toolOk({ drafts: results ?? [] });
    }
    case "get_profile":
      // Search config only — loadProfileConfig never touches CV facts.
      return toolOk({ profile_id: me.profileId, config: await loadProfileConfig(env.DB, me.profileId) });
    case "track_application":
      return trackApplication(env, me, args, deps);
    case "update_application_status":
      return updateApplicationStatus(env, me, args, deps);
    case "add_company":
      return addCompanyTool(env, args, deps);
    case "create_draft":
      return createDraftTool(env, me, args, deps);
    default:
      return null;
  }
}

/**
 * POST /mcp handler. Stateless Streamable HTTP: one JSON-RPC message per
 * request (a JSON array batch is also accepted), JSON responses, no SSE
 * stream (GET -> 405). Notifications get 202 with no body.
 */
export async function handleMcp(request: Request, env: Env, deps: McpDeps): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  const me = await authorizeMcp(request, env);
  if (!me) {
    const header = request.headers.get("authorization") ?? "";
    return mcpUnauthorized(request, header.startsWith("Bearer ") && header.length > 7);
  }
  if (request.method !== "POST") {
    return new Response("method not allowed", { status: 405, headers: { allow: "POST, OPTIONS" } });
  }

  const body: unknown = await request.json().catch(() => null);
  if (body === null) return rpcError(null, -32700, "parse error", 400);
  const messages = (Array.isArray(body) ? body : [body]) as JsonRpcRequest[];
  if (messages.length === 0) return rpcError(null, -32600, "invalid request", 400);

  const responses: unknown[] = [];
  for (const msg of messages) {
    const id: JsonRpcId = msg && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null;
    const isNotification = !msg || !("id" in msg) || msg.id === undefined;
    const method = typeof msg?.method === "string" ? msg.method : "";
    const params = asRecord(msg?.params);

    // Rate limiting: write tool calls (including previews — add_company
    // detection fetches a page) count against RL_STRICT, everything else
    // against RL_READ. Checked before dispatch so a limited call does no work.
    const toolName = method === "tools/call" && typeof params.name === "string" ? params.name : "";
    const limited = await deps.rateLimit(WRITE_TOOLS.has(toolName) ? "write" : "read", request, me);
    if (limited) return limited;

    if (isNotification) continue; // notifications/initialized, notifications/cancelled, ...
    if (!method) {
      responses.push({ jsonrpc: "2.0", id, error: { code: -32600, message: "invalid request" } });
      continue;
    }

    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : LATEST_PROTOCOL;
        responses.push({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "jobber", version: "1.0.0" },
            instructions:
              "Jobber job pipeline. Read tools are free to call. Write tools are confirm-before-act: call without confirm:true to get a preview, show it to the user, and only re-call with confirm:true after they agree. Jobber never submits applications; the user always presses Submit.",
          },
        });
        break;
      }
      case "ping":
        responses.push({ jsonrpc: "2.0", id, result: {} });
        break;
      case "tools/list":
        responses.push({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
        break;
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const args = asRecord(params.arguments);
        try {
          const result = await callTool(env, me, name, args, deps);
          if (!result) {
            responses.push({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${name || "(missing)"}` } });
          } else {
            responses.push({ jsonrpc: "2.0", id, result });
          }
        } catch (err) {
          responses.push({
            jsonrpc: "2.0",
            id,
            result: toolErr(err instanceof Error ? err.message : String(err)),
          });
        }
        break;
      }
      default:
        responses.push({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  }

  if (responses.length === 0) return new Response(null, { status: 202 });
  const payload = Array.isArray(body) ? responses : responses[0];
  return new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

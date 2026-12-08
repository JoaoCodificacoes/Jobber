#!/usr/bin/env node
/**
 * e2e.mjs — end-to-end harness: boots the real worker locally (wrangler dev,
 * local D1, local queue simulation) and drives every feature through HTTP,
 * with token auth (DIGEST_TOKEN), exactly like an API client.
 *
 * Usage (from worker/):
 *   npm run e2e                    # full run: migrate, import, boot, all checks
 *   npm run e2e -- --keep         # don't kill the dev server at the end
 *
 * Checks the live network (real job boards) and needs no Cloudflare
 * credentials: everything runs against wrangler's local simulator.
 */
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const PORT = Number(process.env.E2E_PORT ?? 8799);
const TOKEN = "e2e-local-test-token";
const BASE = `http://127.0.0.1:${PORT}`;
const JOBS_TIMEOUT_MS = Number(process.env.E2E_JOBS_TIMEOUT_MS ?? 180_000);
const WRANGLER_ARGS = ["--config", "wrangler.e2e.toml"];

const results = [];
const check = (name, condition, detail = "") => {
  const status = condition === true ? "pass" : condition === false ? "fail" : condition;
  results.push({ name, status, detail });
  const icon = status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL";
  console.log(`  [${icon}] ${name}${detail ? ` — ${detail}` : ""}`);
};

async function req(path, opts = {}) {
  const url = new URL(path, BASE);
  if (!("authorization" in opts) && !url.searchParams.has("token")) {
    url.searchParams.set("token", TOKEN);
  }
  const res = await fetch(url, {
    ...opts,
    headers: { "content-type": "application/json", ...(opts.headers ?? {}) },
  });
  let body = null;
  const text = await res.text();
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

async function waitForServer(ms = 90_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + "/");
      if (res.ok) return true;
    } catch {}
    await delay(1000);
  }
  return false;
}

async function waitForJobs(ms = JOBS_TIMEOUT_MS) {
  const deadline = Date.now() + ms;
  let last = 0;
  while (Date.now() < deadline) {
    const r = await req("/jobs");
    const n = Array.isArray(r.body?.jobs) ? r.body.jobs.length : 0;
    last = n;
    if (n > 0) return n;
    await delay(5000);
  }
  return last;
}

function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", cwd: process.cwd(), env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}`);
}

async function main() {
  console.log("== e2e: prepare local state ==");
  // schema.sql is the full current schema (fresh local DB bootstrap). The
  // migrations are the path the remote DB took to get here; re-applying them
  // on top of schema.sql duplicates ALTERs, so a fresh local DB uses schema.sql only.
  run("npx", ["wrangler", ...WRANGLER_ARGS, "d1", "execute", "jobber-pipeline", "--local", "--file", "../schema/schema.sql"]);
  run("node", ["../tools/import-companies.mjs", "--apply", "--local"], { WRANGLER_CONFIG: "wrangler.e2e.toml" });

  console.log(`== e2e: boot wrangler dev on :${PORT} ==`);
  const dev = spawn(
    "npx",
    [
      "wrangler", "dev",
      ...WRANGLER_ARGS,
      "--port", String(PORT),
      "--test-scheduled",
      "--var", `DIGEST_TOKEN:${TOKEN}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } }
  );
  const logTail = [];
  dev.stdout.on("data", (d) => logTail.push(d.toString()));
  dev.stderr.on("data", (d) => logTail.push(d.toString()));
  const cleanup = () => { try { dev.kill("SIGTERM"); } catch {} };
  process.on("exit", cleanup);

  try {
    if (!(await waitForServer())) {
      console.error(logTail.slice(-30).join(""));
      throw new Error("wrangler dev did not become ready in 90s");
    }

    console.log("== e2e: auth & static assets ==");
    let r = await fetch(BASE + "/jobs");
    check("unauthenticated /jobs is hidden (404)", r.status === 404, `status ${r.status}`);
    r = await req("/jobs?token=wrong-token", { headers: {} });
    check("bad token /jobs rejected (404)", r.status === 404, `status ${r.status}`);
    const ui = await fetch(BASE + "/");
    check("UI served at /", ui.ok && (ui.headers.get("content-type") ?? "").includes("text/html"));
    const cfg = await fetch(BASE + "/config.js");
    check("/config.js served", cfg.ok, `status ${cfg.status}`);

    console.log("== e2e: profile API ==");
    r = await req("/profile");
    check("GET /profile", r.status === 200 && typeof r.body === "object" && r.body !== null, `profile_id ${r.body?.profile_id}, stored ${r.body?.stored}`);
    r = await req("/profile", { method: "PUT", body: JSON.stringify({ query: "backend engineer", tiers: ["A", "B"], countries: ["DE"] }) });
    check("PUT /profile (valid config)", r.status === 200 && r.body?.ok === true);
    r = await req("/profile", { method: "PUT", body: JSON.stringify({ tiers: ["X"] }) });
    check("PUT /profile rejects invalid config (400)", r.status === 400);

    console.log("== e2e: BYOK AI providers ==");
    r = await req("/ai/providers");
    check("GET /ai/providers", r.status === 200, `status ${r.status}`);

    console.log("== e2e: applications & drafts (empty state) ==");
    r = await req("/applications");
    check("GET /applications", r.status === 200 && Array.isArray(r.body?.applications ?? r.body), `status ${r.status}`);
    r = await req("/drafts");
    check("GET /drafts", r.status === 200, `status ${r.status}`);
    r = await req("/applications", { method: "POST", body: JSON.stringify({ job_uid: "nonexistent" }) });
    check("POST /applications unknown job -> 404", r.status === 404);

    console.log("== e2e: manual round trigger (new endpoint) ==");
    r = await req("/admin/scrape-round", { method: "POST" });
    check(
      "POST /admin/scrape-round enqueues a round",
      r.status === 200 && r.body?.ok === true && typeof r.body?.roundId === "number",
      `round ${r.body?.roundId}, expected ${r.body?.expected} companies`
    );
    const roundId = r.body?.roundId;
    const noAuth = await fetch(BASE + "/admin/scrape-round", { method: "POST" });
    check("POST /admin/scrape-round without token -> 404", noAuth.status === 404);

    console.log("== e2e: cron handler ==");
    const cron = await fetch(`${BASE}/__scheduled`);
    check("scheduled() via /__scheduled", cron.status === 200, `status ${cron.status}`);

    console.log("== e2e: queue drains -> jobs appear ==");
    const jobs = await waitForJobs();
    check("GET /jobs returns scraped roles", jobs > 0, `${jobs} roles`);
    r = await req("/jobs?tier=A");
    check("GET /jobs?tier=A filter", r.status === 200 && Array.isArray(r.body?.jobs));

    if (jobs > 0) {
      const full = await req("/jobs");
      const job = full.body.jobs[0];
      r = await req("/applications", { method: "POST", body: JSON.stringify({ job_uid: job.uid, status: "interested" }) });
      check("POST /applications creates a tracking row", r.status === 200 && r.body?.ok === true, `app ${r.body?.id ?? ""} for "${job.title}"`);
      if (r.body?.ok) {
        const appId = r.body.id ?? r.body.application_id;
        if (appId) {
          const upd = await req(`/applications/${appId}`, { method: "PATCH", body: JSON.stringify({ status: "applied" }) });
          check("PATCH /applications/:id updates status", upd.status === 200 && upd.body?.ok === true);
        }
      }
    }

    console.log("== e2e: digest ==");
    r = await req("/digest");
    check(
      "GET /digest returns markdown",
      r.status === 200 && typeof (r.body?.markdown ?? r.body) === "string" && String(r.body?.markdown ?? r.body).length > 0,
      `${String(r.body?.markdown ?? r.body ?? "").length} chars`
    );

    console.log("== e2e: chat (AI-dependent) ==");
    r = await req("/chat", { method: "POST", body: JSON.stringify({ message: "show me the digest" }) });
    check(
      "POST /chat responds",
      r.status === 200,
      r.status === 200 ? `intent ${r.body?.intent ?? "?"}` : `status ${r.status} (local dev may lack the Workers AI binding)`
    );
  } finally {
    if (process.argv.includes("--keep")) {
      console.log(`\n== e2e: --keep: dev server left running at ${BASE}?token=${TOKEN} ==`);
    } else {
      cleanup();
    }
  }

  const fails = results.filter((x) => x.status === "fail");
  const warns = results.filter((x) => x.status === "warn");
  console.log(`\n== e2e summary: ${results.length - fails.length - warns.length} pass, ${warns.length} warn, ${fails.length} fail ==`);
  if (fails.length) {
    for (const f of fails) console.error(`  FAIL: ${f.name} — ${f.detail}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("\ne2e aborted:", e.message);
  process.exit(1);
});

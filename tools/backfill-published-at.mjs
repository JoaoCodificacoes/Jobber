#!/usr/bin/env node
/**
 * backfill-published-at.mjs — one-off: set jobs.published_at for existing rows
 * by re-reading the boards' public job lists (Ashby publishedAt, Lever
 * createdAt, Greenhouse SSR updated_at). Run once from CI
 * (.github/workflows/backfill.yml); nightly rounds keep the column fresh via
 * the normal upsert afterwards.
 *
 * Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (fallback: the repo's
 * wrangler.toml account). DB id is pinned below (wrangler.toml).
 */
import { readFileSync } from "node:fs";

const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID || "fc5a8e8e2638cc3800104d7a41b0fb00";
const DB = "1d2ff688-1d6f-4d89-ab07-0dc96a3257f6";
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!TOKEN) throw new Error("CLOUDFLARE_API_TOKEN missing");

const companies = JSON.parse(readFileSync("companies.json", "utf8")).companies.filter(
  (c) => c.active && ["ashby", "lever", "greenhouse"].includes(c.board_type)
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ashbyDates(slug) {
  const res = await fetch(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
  if (!res.ok) throw new Error(`ashby ${slug}: HTTP ${res.status}`);
  const json = await res.json();
  return (json.jobs ?? []).map((j) => ({
    id: String(j.id),
    at: j.publishedAt ? Math.floor(new Date(j.publishedAt).getTime() / 1000) : null,
  }));
}

async function leverDates(slug) {
  const res = await fetch(`https://api.lever.co/v0/postings/${slug}?mode=json`);
  if (!res.ok) throw new Error(`lever ${slug}: HTTP ${res.status}`);
  const json = await res.json();
  return (Array.isArray(json) ? json : []).map((j) => ({
    id: String(j.id),
    at: j.createdAt ? Math.floor(j.createdAt / 1000) : null,
  }));
}

// Greenhouse blocks the boards API from datacenter IPs, but the SSR board page
// embeds the job list (with updated_at) as JSON — same trick the worker uses.
async function greenhouseDates(slug) {
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const res = await fetch(`https://job-boards.greenhouse.io/${slug}?page=${page}`);
    if (!res.ok) throw new Error(`greenhouse ${slug}: HTTP ${res.status}`);
    const html = await res.text();
    const marker = '"data":[';
    const markerIdx = html.indexOf(marker);
    if (markerIdx === -1) break;
    const arrayStart = html.indexOf("[", markerIdx);
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = arrayStart; i < html.length; i++) {
      const ch = html[i];
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === '"') { inString = !inString; continue; }
      if (inString) continue;
      if (ch === "[") depth++;
      if (ch === "]") {
        depth--;
        if (depth === 0) {
          const jobs = JSON.parse(html.slice(arrayStart, i + 1));
          for (const j of jobs) out.push({
            id: String(j.id),
            at: j.updated_at
              ? typeof j.updated_at === "string"
                ? Math.floor(new Date(j.updated_at).getTime() / 1000)
                : j.updated_at
              : null,
          });
          break;
        }
      }
    }
    const totalPages = Number(/"total_pages":(\d+)/.exec(html)?.[1] ?? 1);
    if (page >= totalPages) break;
    await sleep(300);
  }
  return out;
}

async function applyUpdates(board, items) {
  const statements = [];
  for (const it of items) {
    if (!it.at) continue;
    const when = Math.floor(it.at);
    if (!Number.isFinite(when) || when > Math.floor(Date.now() / 1000) || when < 946684800) continue;
    statements.push(
      `UPDATE jobs SET published_at = ${when} WHERE board = '${board.replace(/'/g, "''")}' AND job_id = '${it.id.replace(/'/g, "''")}' AND published_at IS NULL`
    );
  }
  const CHUNK = 100;
  for (let i = 0; i < statements.length; i += CHUNK) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DB}/query`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ sql: statements.slice(i, i + CHUNK).join(";\n") }),
      }
    );
    const body = await res.json();
    if (!body.success) throw new Error(`D1 update failed: ${JSON.stringify(body.errors)}`);
  }
  return statements.length;
}

let totalUpdates = 0;
const failures = [];
for (const c of companies) {
  const board = `${c.board_type}:${c.slug}`;
  try {
    const dates =
      c.board_type === "ashby" ? await ashbyDates(c.slug)
      : c.board_type === "lever" ? await leverDates(c.slug)
      : await greenhouseDates(c.slug);
    const n = await applyUpdates(board, dates);
    totalUpdates += n;
    console.log(`${board}: ${dates.length} listings, ${n} updates`);
  } catch (err) {
    failures.push(`${board}: ${err.message}`);
    console.log(`WARN ${board}: ${err.message}`);
  }
  await sleep(200);
}
console.log(`\nDone. published_at updates applied: ${totalUpdates}`);
if (failures.length) console.log(`Failures (${failures.length}): ${failures.join(" | ")}`);

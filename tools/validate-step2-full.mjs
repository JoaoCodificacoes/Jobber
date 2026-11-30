#!/usr/bin/env node
/**
 * validate-step2-full.mjs — full-fleet validation.
 * Fetches EVERY active company in companies.json whose board_type has a
 * Step 2 fetcher (ashby, lever, smartrecruiters; greenhouse is egress-blocked
 * from datacenter IPs and is validated by the deployed Worker's runs rows).
 * Reports per-company stats, errors, aggregate tier/level distribution, and
 * suspicious results (empty boards, generic-slug risks).
 */
import { readFile, writeFile } from "node:fs/promises";
import { fetchAshby } from "../worker/src/fetchers/ashby.ts";
import { fetchLever } from "../worker/src/fetchers/lever.ts";
import { fetchSmartrecruiters } from "../worker/src/fetchers/smartrecruiters.ts";
import { normalizeRaw } from "../worker/src/normalize.ts";

const FETCHERS = { ashby: fetchAshby, lever: fetchLever, smartrecruiters: fetchSmartrecruiters };
const { companies } = JSON.parse(await readFile(new URL("../companies.json", import.meta.url), "utf8"));

const active = companies.filter(
  (c) => c.board_type in FETCHERS && !c.board_type.startsWith("link") && !c.needsVerify?.includes("generic")
);
console.log(`Active fetchable companies: ${active.length} (${Object.keys(FETCHERS).join(", ")})`);

const results = [];
const tiers = { A: 0, B: 0, C: 0 };
const levels = { junior: 0, mid: 0, senior: 0 };
let fetchedTotal = 0, euTotal = 0, errors = 0, emptyBoards = [];

for (const c of active) {
  const slug = c.slug || c.name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const line = { name: c.name, board: c.board_type, slug, fetched: 0, eu: 0, nonEu: 0, error: null };
  try {
    const raws = await FETCHERS[c.board_type]({ slug });
    line.fetched = raws.length;
    for (const raw of raws) {
      const job = await normalizeRaw(c.board_type, slug, raw);
      if (job) { line.eu += 1; tiers[job.tier]++; levels[job.level]++; }
      else line.nonEu += 1;
    }
    if (raws.length === 0) emptyBoards.push(`${c.name} (${c.board_type}:${slug})`);
  } catch (e) {
    line.error = String(e).slice(0, 110);
    errors++;
  }
  results.push(line);
  const mark = line.error ? "✗" : line.eu > 0 ? "✓" : line.fetched > 0 ? "△" : "○";
  console.log(`${mark} ${c.name.padEnd(24)} ${c.board_type}:${slug.padEnd(14)} fetched=${String(line.fetched).padStart(4)} eu=${String(line.eu).padStart(4)} ${line.error ?? ""}`);
  fetchedTotal += line.fetched; euTotal += line.eu;
}

console.log("\n=== AGGREGATE ===");
console.log(`companies: ${active.length}  errors: ${errors}  jobs fetched: ${fetchedTotal}  EU-normalized: ${euTotal}`);
console.log(`tiers: ${JSON.stringify(tiers)}  levels: ${JSON.stringify(levels)}`);
console.log(`empty boards (${emptyBoards.length}): ${emptyBoards.join(", ") || "none"}`);

await writeFile("validation-report.json", JSON.stringify({
  at: new Date().toISOString(),
  active: active.length, errors, fetchedTotal, euTotal, tiers, levels, emptyBoards, results,
}, null, 2));
console.log("\nwritten: validation-report.json");

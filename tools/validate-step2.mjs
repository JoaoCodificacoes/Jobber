#!/usr/bin/env node
/**
 * validate-step2.mjs — Step 2 validation harness.
 * Runs the real fetchers + normalizer + hashing against LIVE boards and
 * prints evidence: fetched counts, tier/level distribution, hash checks,
 * dedup behavior, and a rendered digest sample.
 *
 * Greenhouse is fixture-tested here (its API blocks datacenter egress);
 * the deployed Worker validates it for real via runs rows.
 */
import { fetchAshby } from "../worker/src/fetchers/ashby.ts";
import { fetchGreenhouse } from "../worker/src/fetchers/greenhouse.ts";
import { fetchLever } from "../worker/src/fetchers/lever.ts";
import { fetchSmartrecruiters } from "../worker/src/fetchers/smartrecruiters.ts";
import { normalizeRaw, listHash } from "../worker/src/normalize.ts";
import { renderMarkdown } from "../worker/src/digest.ts";

const LIVE = [
  { company: "Docker", board: "ashby", slug: "docker" },
  { company: "Perplexity", board: "ashby", slug: "perplexity" },
  { company: "Mistral AI", board: "ashby", slug: "mistral.ai" },
  { company: "Palantir", board: "lever", slug: "palantir" },
  { company: "Spotify", board: "lever", slug: "spotify" },
  { company: "Uber", board: "smartrecruiters", slug: "uber" },
  { company: "HashiCorp", board: "smartrecruiters", slug: "hashicorp" },
];

const FETCHERS = { ashby: fetchAshby, lever: fetchLever, smartrecruiters: fetchSmartrecruiters };

const normalized = [];
const dropped = {};
let failures = 0;

console.log("=== LIVE FEED VALIDATION ===");
for (const t of LIVE) {
  try {
    const raws = await FETCHERS[t.board]({ slug: t.slug });
    let inJobs = 0;
    for (const raw of raws) {
      const job = await normalizeRaw(t.board, t.slug, raw);
      if (!job) { dropped[t.company] = (dropped[t.company] ?? 0) + 1; continue; }
      normalized.push({ ...job, company: t.company }); inJobs++;
    }
    console.log(`✓ ${t.company.padEnd(12)} ${t.board}:${t.slug.padEnd(12)} fetched=${String(raws.length).padStart(4)} eu=${String(inJobs).padStart(4)} droppedNonEu=${dropped[t.company] ?? 0}`);
  } catch (e) {
    failures++;
    console.log(`✗ ${t.company}: ${String(e).slice(0, 90)}`);
  }
}

console.log("\n=== GREENHOUSE FIXTURE (API blocks datacenter egress) ===");
{
  const fixture = {
    jobs: [
      { id: 8894177002, title: "Graduate Software Engineer, AI Compute Libraries", location: { name: "Bristol, UK" }, absolute_url: "https://job-boards.greenhouse.io/graphcore/jobs/8894177002" },
      { id: 8894177003, title: "Software Engineer", location: { name: "Remote - Germany" }, absolute_url: "https://example.test/g2" },
      { id: 8894177004, title: "Senior Software Engineer", location: { name: "San Francisco, CA" }, absolute_url: "https://example.test/g3" },
      { id: 8894177005, title: "Junior Software Engineer", location: { name: "Lisbon, Portugal" }, absolute_url: "https://example.test/g4" },
    ],
  };
  globalThis.fetch = async () => ({ ok: true, json: async () => fixture });
  const raws = await fetchGreenhouse({ slug: "graphcore" });
  for (const raw of raws) {
    const job = await normalizeRaw("greenhouse", "graphcore", raw);
    if (job) normalized.push({ ...job, company: "Graphcore (fixture)" });
    else console.log(`  dropped (non-EU or unresolvable): ${raw.locationText}`);
  }
  console.log(`✓ fixture: ${raws.length} raw, ${normalized.filter(j=>j.company==="Graphcore (fixture)").length} EU-normalized`);
}

console.log("\n=== TIER / LEVEL DISTRIBUTION ===");
const tiers = { A: 0, B: 0, C: 0 };
const levels = { junior: 0, mid: 0, senior: 0 };
for (const j of normalized) { tiers[j.tier]++; levels[j.level]++; }
console.log("tiers:", JSON.stringify(tiers), "levels:", JSON.stringify(levels));

console.log("\n=== HASH CHECKS ===");
{
  const h1 = await listHash("ashby:test", "Software Engineer", "PT", "Lisbon", "junior");
  const h2 = await listHash("ashby:test", "software engineer ", "PT", "Lisbon", "junior");
  const h3 = await listHash("ashby:test", "Software Engineer", "DE", "Berlin", "mid");
  const h4 = await listHash("lever:other", "Software Engineer", "PT", "Lisbon", "junior");
console.log("case/whitespace-insensitive:", h1 === h2 ? "PASS" : "FAIL");
console.log("company-sensitive (same title, different board):", h1 !== h4 ? "PASS" : "FAIL");
  console.log("location-sensitive:", h1 !== h3 ? "PASS" : "FAIL");
  const dupes = normalized.filter((j, i, a) => a.findIndex(x => x.repostHash === j.repostHash) !== i);
  console.log("duplicate hashes across boards:", dupes.length === 0 ? "none (expected: distinct companies/titles)" : JSON.stringify(dupes.length));
}

console.log("\n=== TIER-A SAMPLE (what the digest surfaces first) ===");
const tierA = normalized.filter((j) => j.tier === "A").slice(0, 8);
for (const j of tierA) console.log(` A ${j.company}: ${j.title} [${j.level}] ${j.url}`);

console.log("\n=== RENDERED DIGEST SAMPLE (first 25 lines) ===");
const rows = normalized.map((j) => ({ tier: j.tier, company: j.company, title: j.title, city: j.city, country: j.country, level: j.level, url: j.url }));
const md = renderMarkdown(rows, "this validation run");
console.log(md.split("\n").slice(0, 25).join("\n"));

console.log(`\n=== RESULT: ${failures === 0 ? "ALL LIVE FETCHES OK" : failures + " FAILURES"} ===`);
process.exit(failures === 0 ? 0 : 1);

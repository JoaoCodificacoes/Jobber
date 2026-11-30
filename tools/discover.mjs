#!/usr/bin/env node
/**
 * discover.mjs — probe a company and classify how it can be scraped.
 *
 * Classification ladder (best wins):
 *   feed:<board>   — public JSON job feed (worker-friendly, light endpoint)
 *   json-api       — custom JSON API (Amazon, Microsoft, Netflix, ...)
 *   workday        — Workday JSON search (may need per-posting detail calls)
 *   needs-browser  — careers page is JS-rendered; needs Browser Rendering (worker)
 *                    or Playwright (local scraper)
 *   links-only     — nothing scrapable found; careers URL for the UI only
 *
 * Usage:
 *   node tools/discover.mjs "Company Name" https://careers.example.com
 *   node tools/discover.mjs --batch companies.json     (classifies every entry)
 *
 * Output: one JSON record per company on stdout (batch mode writes
 * discovery-report.json). Exit 0 always; failures are classifications.
 */

const UA = "Mozilla/5.0 (compatible; jobber-discovery/1.0)";

async function tryFetch(url, opts = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "user-agent": UA, accept: "application/json,text/html;q=0.9", ...opts.headers },
      ...opts,
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text, url: res.url };
  } catch (e) {
    return { ok: false, status: 0, text: "", url, error: String(e) };
  } finally {
    clearTimeout(timer);
  }
}

function parseJSON(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

const FEED_PROBES = {
  async greenhouse(slug) {
    const r = await tryFetch(`https://boards-api.greenhouse.io/v0/boards/${slug}/jobs`);
    const j = parseJSON(r.text);
    if (r.ok && j && Array.isArray(j.jobs)) {
      const offices = j.jobs.some((x) => !x.location?.name);
      return { type: "feed:greenhouse", jobs: j.jobs.length, needsOfficesCall: offices };
    }
  },
  async ashby(slug) {
    const r = await tryFetch(
      `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
      { headers: { accept: "application/json" } }
    );
    const j = parseJSON(r.text);
    if (r.ok && Array.isArray(j?.jobs) && j.jobs.length > 0) return { type: "feed:ashby", jobs: j.jobs.length };
    // GraphQL variant used by the scraper
    const g = await tryFetch("https://boards.ashbyhq.com/api/non-user-graphql?op=ApiJobBoardWithTeams", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `query ApiJobBoardWithTeams($organizationHostedJobBoardHandle: String!) {
          jobBoard: jobBoardByHandle(handle: $organizationHostedJobBoardHandle) { jobs { id title location } } }`,
        variables: { organizationHostedJobBoardHandle: slug },
      }),
    });
    const gj = parseJSON(g.text);
    const jobs = gj?.data?.jobBoard?.jobs;
    if (g.ok && Array.isArray(jobs) && jobs.length > 0) return { type: "feed:ashby", jobs: jobs.length };
  },
  async lever(slug) {
    const r = await tryFetch(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    const j = parseJSON(r.text);
    if (r.ok && Array.isArray(j)) return { type: "feed:lever", jobs: j.length };
  },
  async smartrecruiters(slug) {
    const r = await tryFetch(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=10`);
    const j = parseJSON(r.text);
    if (r.ok && Array.isArray(j?.content) && j.content.length > 0 && j.totalFound > 0)
      return { type: "feed:smartrecruiters", jobs: j.totalFound };
  },
  async workable(slug) {
    const r = await tryFetch(`https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`);
    const j = parseJSON(r.text);
    if (r.ok && Array.isArray(j?.jobs) && j.jobs.length > 0)
      return { type: "feed:workable", jobs: j.jobs.length };
  },
};

function slugCandidates(name, url, slug) {
  const cands = [];
  if (slug) cands.push(...slug.split("|").map((s) => s.trim()).filter(Boolean));
  if (url) {
    // Known board URL shapes — extract the slug directly from the path.
    let m = url.match(/boards\.greenhouse\.io\/([a-z0-9_.-]+)/i);
    if (m) cands.push(m[1]);
    m = url.match(/boards\.ashbyhq\.com\/([a-z0-9_.-]+)/i);
    if (m) cands.push(m[1]);
    m = url.match(/jobs\.(?:lever\.co|smartrecruiters\.com)\/([a-z0-9_.-]+)/i);
    if (m) cands.push(m[1]);
    m = url.match(/apply\.workable\.com\/([a-z0-9_.-]+)/i);
    if (m) cands.push(m[1]);
  }
  const fromName = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (fromName) cands.push(fromName);
  return [...new Set(cands)];
}

// Some boards' JSON APIs block datacenter egress IPs with 404s while the board
// page itself loads (observed: boards-api.greenhouse.io from sandbox egress).
// If the board page exists, the feed is standardized — classify with a caveat.
const BOARD_PAGE_PROBES = {
  greenhouse: (s) => `https://boards.greenhouse.io/${s}`,
  ashby: (s) => `https://boards.ashbyhq.com/${s}`,
  lever: (s) => `https://jobs.lever.co/${s}`,
  smartrecruiters: (s) => `https://jobs.smartrecruiters.com/${s}`,
  workable: (s) => `https://apply.workable.com/${s}`,
};

async function likelyFeedWhenApiBlocked(board, slug) {
  const r = await tryFetch(BOARD_PAGE_PROBES[board](slug), { headers: { accept: "text/html" } });
  if (r.status !== 200) return null;
  // SPA shells return 200 for nonexistent companies — require real job content.
  // Greenhouse board pages are React SPAs: no href job links, but a real board
  // serves >50KB of embedded app state vs ~12KB for the 404 shell.
  const jobLinks = r.text.match(/href="[^"]*\/job[^"\?]*/gi)?.length ?? 0;
  const jobish = r.text.match(/job|position|opening|vacanc/i)?.length ?? 0;
  if (jobLinks >= 1 || jobish >= 3 || r.text.length > 50000)
    return { type: `feed:${board}`, jobs: null, note: `API probe blocked from this egress (404); board page exists — verify feed from CI/Worker` };
  return null;
}

async function probeWorkday(url) {
  if (!/myworkdayjobs\.com|wd\d+\.myworkday/i.test(url)) return null;
  const m = url.match(/https?:\/\/([^/]+)\/(?:wday\/cxs\/)?([^/]+)\/([^/?#]+)/i);
  if (!m) return { type: "workday" };
  const [, host, tenant, site] = m;
  const r = await tryFetch(`https://${host}/wday/cxs/${tenant}/${site}/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: "" }),
  });
  const j = parseJSON(r.text);
  if (r.ok && j?.jobPostings) return { type: "workday", jobs: j.total };
  return { type: "workday", note: "JSON search probe failed; URL is Workday" };
}

async function probeCareersPage(url) {
  const r = await tryFetch(url, { headers: { accept: "text/html" } });
  if (!r.ok && r.status === 403) return { type: "needs-browser", note: "403 to plain HTTP (HRT/Revolut/Epic pattern)" };
  const html = r.text;
  const jobish = html.match(/job|position|opening|vacanc|career/gi)?.length ?? 0;
  const hasRoot = /id="root"|id="app"|__NEXT_DATA__|__NUXT__/i.test(html);
  if (r.ok && hasRoot && jobish < 5)
    return { type: "needs-browser", note: "JS-rendered app shell; no job content in static HTML" };
  if (r.ok && jobish >= 5) return { type: "needs-browser", note: "jobs present in HTML; may still be usable headless" };
  return { type: "links-only", note: `fetch status ${r.status}` };
}

async function classifyCompany(entry) {
  const { name, url, slug } = entry;
  const out = { name, url: url ?? null, slug: slug ?? null, type: "links-only", jobs: null, note: null };
  const cands = slugCandidates(name, url, slug);

  for (const c of cands) {
    for (const [board, probe] of Object.entries(FEED_PROBES)) {
      const hit = await probe(c);
      if (hit) {
        return { ...out, ...hit, slug: c, proven: { board, slug: c } };
      }
      const likely = await likelyFeedWhenApiBlocked(board, c);
      if (likely) return { ...out, ...likely, slug: c, proven: { board, slug: c, caveat: true } };
    }
  }

  const wd = url ? await probeWorkday(url) : null;
  if (wd) return { ...out, ...wd };

  if (url) {
    const page = await probeCareersPage(url);
    return { ...out, ...page };
  }
  out.note = "no url provided and no slug matched";
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--batch") {
    const { readFile, writeFile } = await import("node:fs/promises");
    const { companies } = JSON.parse(await readFile(args[1], "utf8"));
    const report = [];
    for (const c of companies) {
      // Pre-typed entries (HANDOFF knowledge) are recorded as-is, not probed.
      if (c.board_type && c.board_type !== "discover") {
        report.push({ name: c.name, slug: c.slug ?? null, type: c.board_type, jobs: null, note: c.notes ?? null, seeded: true });
        console.error(`= ${c.name.padEnd(28)} ${c.board_type} (seeded)`);
        continue;
      }
      const rec = await classifyCompany(c);
      report.push(rec);
      const flag = rec.type === "links-only" ? "✗" : rec.type.startsWith("feed:") ? "✓" : "△";
      console.error(`${flag} ${c.name.padEnd(28)} ${rec.type}${rec.jobs != null ? ` (${rec.jobs})` : ""} ${rec.note ?? ""}`);
    }
    await writeFile("discovery-report.json", JSON.stringify(report, null, 2));
    const by = {};
    for (const r of report) by[r.type] = (by[r.type] ?? 0) + 1;
    console.error("\nSummary:", JSON.stringify(by));
  } else {
    const [name, url] = [args[0], args.find((a) => a.startsWith("http"))];
    console.log(JSON.stringify(await classifyCompany({ name, url }), null, 2));
  }
}

main();

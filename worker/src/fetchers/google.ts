import type { RawJob } from "../types.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64 x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

// Google Careers SSR results pages (verified: no auth, 20 jobs/page, ?page=N
// paginates, titles in aria-label="Learn more about ...", locations next to
// the `place` icon). We sweep key EU offices, 2 pages each, and let
// normalize drop non-EU rows. Subrequest budget: 10 cities x 2 pages = 20.
const CITIES = [
  "Lisbon", "London", "Dublin", "Zurich", "Munich", "Amsterdam",
  "Paris", "Berlin", "Madrid", "Warsaw",
];
const PAGES_PER_CITY = 2;

function parseCards(html: string): RawJob[] {
  const jobs: RawJob[] = [];
  const seen = new Set<string>();
  const re = /<a[^>]*href="jobs\/results\/(\d+)(?:-([^"?]*))?\?[^"]*"[^>]*aria-label="Learn more about ([^"]+)"/g;
  for (const m of html.matchAll(re)) {
    const id = m[1];
    if (seen.has(id)) continue;
    seen.add(id);
    // find the nearest location span BEFORE this match (card markup puts the
    // `place` icon span above the Learn-more link, up to ~5 KB away)
    const idx = m.index ?? 0;
    const head = html.slice(Math.max(0, idx - 6000), idx);
    const locM = head.match(/<i[^>]*>place<\/i><span[^>]*>([^<]+)<\/span>/);
    jobs.push({
      externalId: id,
      title: m[3].trim(),
      locationText: locM ? locM[1].trim() : "",
      url: `https://www.google.com/about/careers/applications/jobs/results/${id}${m[2] ? `-${m[2]}` : ""}`,
    });
  }
  return jobs;
}

export async function fetchGoogle(opts: { fetch?: typeof fetch }): Promise<RawJob[]> {
  const jobs: RawJob[] = [];
  const seen = new Set<string>();
  for (const city of CITIES) {
    for (let p = 1; p <= PAGES_PER_CITY; p++) {
      const url = `https://www.google.com/about/careers/applications/jobs/results/?location=${encodeURIComponent(city)}&distance=50&hl=en&gl=us${p > 1 ? `&page=${p}` : ""}`;
      const res = await (opts.fetch ?? fetch)(url, { headers: { "user-agent": UA } });
      if (!res.ok) throw new Error(`google ${city} p${p}: HTTP ${res.status}`);
      const pageJobs = parseCards(await res.text());
      for (const j of pageJobs) {
        if (!seen.has(j.externalId)) {
          seen.add(j.externalId);
          jobs.push(j);
        }
      }
      if (pageJobs.length === 0) break;
    }
  }
  return jobs;
}

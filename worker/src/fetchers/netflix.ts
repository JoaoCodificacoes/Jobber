import type { RawJob } from "../types.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64 x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const PAGE_SIZE = 100;
const MAX_PAGES = 6;

interface PhenomPosition {
  id: number;
  name?: string;
  location?: string;
  canonicalPositionUrl?: string;
}

// Netflix runs a Phenom CMS ("pcs" assets) behind explore.jobs.netflix.net.
// The SPA calls the public Phenom API (verified: 456 total, no auth needed):
//   GET /api/apply/v2/jobs?num=100&start=N
// Positions carry id, name, location and canonicalPositionUrl.
// Cloudflare Worker egress is 429-blocked by Netflix (verified in
// production), but the same API answers via ScrapingAnt (browser=false,
// datacenter exit, 1 credit per page). Fall back on 429.
export async function fetchNetflix(opts: { proxy?: { scrapingantApiKey?: string }; fetch?: typeof fetch }): Promise<RawJob[]> {
  const proxyKey = opts.proxy?.scrapingantApiKey;
  const jobs: RawJob[] = [];
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && jobs.length < total; page++) {
    const url = `https://explore.jobs.netflix.net/api/apply/v2/jobs?num=${PAGE_SIZE}&start=${page * PAGE_SIZE}`;
    let res = await (opts.fetch ?? fetch)(url, {
      headers: { "user-agent": UA, accept: "application/json", referer: "https://explore.jobs.netflix.net/search/" },
    });
    if (res.status === 429 && proxyKey) {
      const sa = await (opts.fetch ?? fetch)(
        `https://api.scrapingant.com/v2/general?url=${encodeURIComponent(url)}&browser=false`,
        { headers: { "x-api-key": proxyKey } }
      );
      if (sa.ok) {
        const body = JSON.parse(await sa.text()) as { count?: number; positions?: PhenomPosition[] };
        total = body.count ?? 0;
        for (const p of body.positions ?? []) {
          jobs.push({
            externalId: String(p.id),
            title: p.name?.trim() ?? "",
            locationText: p.location ?? "",
            url: p.canonicalPositionUrl ?? `https://explore.jobs.netflix.net/job/${p.id}`,
          });
        }
        if ((body.positions ?? []).length === 0) break;
        continue;
      }
    }
    if (!res.ok) throw new Error(`netflix: HTTP ${res.status}`);
    const body = (await res.json()) as { count?: number; positions?: PhenomPosition[] };
    total = body.count ?? 0;
    for (const p of body.positions ?? []) {
      jobs.push({
        externalId: String(p.id),
        title: p.name?.trim() ?? "",
        locationText: p.location ?? "",
        url: p.canonicalPositionUrl ?? `https://explore.jobs.netflix.net/job/${p.id}`,
      });
    }
    if ((body.positions ?? []).length === 0) break;
  }
  return jobs;
}

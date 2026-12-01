import type { RawJob } from "../types.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64 x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const PAGE_SIZE = 100;
const MAX_PAGES = 4;

interface MsftPosting {
  id?: string;
  jobId?: string;
  title?: string;
  jobPostingUrl?: string;
  locations?: { name?: string }[];
}

// pcsx search API 429s all datacenter egress (verified: sandbox, GitHub
// Actions, Cloudflare Workers). Retry once, then fall back to ScrapingAnt
// (residential) using one credit per page. Verified upstream shape:
// { totalJobs, jobPostings: [{ id, title, locations:[{name}], jobPostingUrl }] }
async function searchUrl(page: number): Promise<string> {
  return `https://apply.careers.microsoft.com/api/pcsx/search?api-version=v1.0&locale=en-us&$top=${PAGE_SIZE}&$skip=${page * PAGE_SIZE}`;
}

async function fetchPage(url: string, proxyKey?: string): Promise<Response> {
  const direct = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" } });
  if (direct.ok) return direct;
  if (proxyKey && direct.status === 429) {
    const proxied = await fetch(
      `https://api.scrapingant.com/v2/general?url=${encodeURIComponent(url)}&proxy_country=us&browser=false&x-api-key=${proxyKey}`
    );
    return proxied;
  }
  return direct;
}

export async function fetchMicrosoft(opts: { proxy?: { scrapingantApiKey?: string } }): Promise<RawJob[]> {
  const proxyKey = opts.proxy?.scrapingantApiKey;
  const jobs: RawJob[] = [];
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && jobs.length < total; page++) {
    const res = await fetchPage(await searchUrl(page), proxyKey);
    if (!res.ok) throw new Error(`microsoft: HTTP ${res.status}`);
    const body = (await res.json()) as { totalJobs?: number; jobPostings?: MsftPosting[] };
    total = body.totalJobs ?? 0;
    for (const p of body.jobPostings ?? []) {
      jobs.push({
        externalId: p.id ?? p.jobId ?? "",
        title: p.title?.trim() ?? "",
        locationText: p.locations?.map((l) => l.name).filter(Boolean).join(", ") ?? "",
        url: p.jobPostingUrl ?? "",
      });
    }
    if ((body.jobPostings ?? []).length === 0) break;
  }
  return jobs;
}

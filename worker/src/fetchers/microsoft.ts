import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

const PAGE_SIZE = 100;
const MAX_PAGES = 8;

interface MsftPosting {
  id?: string;
  jobId?: string;
  title?: string;
  jobPostingUrl?: string;
  locations?: { name?: string }[];
}

// pcsx search API. Sandbox egress is 429-blocked (datacenter rate limit), but
// the same endpoint was expected to pass from Worker egress (cf:gha pattern).
// Global search paged by $skip; normalize drops non-EU rows.
export async function fetchMicrosoft(_opts: { slug?: string }): Promise<RawJob[]> {
  const jobs: RawJob[] = [];
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && jobs.length < total; page++) {
    const url = `https://apply.careers.microsoft.com/api/pcsx/search?api-version=v1.0&locale=en-us&$top=${PAGE_SIZE}&$skip=${page * PAGE_SIZE}`;
    const res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" } });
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

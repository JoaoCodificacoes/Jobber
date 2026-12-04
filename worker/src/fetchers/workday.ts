import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

const PAGE_SIZE = 20;
// Workday sorts newest-first; paging 200 deep nightly catches new EU roles
// while staying inside the free-tier subrequest budget (50/invocation).
const MAX_PAGES = 10;

interface WdPosting {
  title?: string;
  externalPath?: string;
  locations?: { name?: string }[];
  bulletFields?: { locations?: string[] };
}

// Workday CXS POST search. Config carries host and site, e.g.
// { "host": "nvidia.wd1.myworkdayjobs.com", "site": "NVIDIAExternalJobSite" }.
export async function fetchWorkday(opts: { config?: Record<string, unknown>; fetch?: typeof fetch }): Promise<RawJob[]> {
  const host = String(opts.config?.host ?? "");
  const site = String(opts.config?.site ?? "");
  if (!host || !site) throw new Error(`workday: missing host/site config`);
  const jobs: RawJob[] = [];
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && jobs.length < total; page++) {
    const res = await (opts.fetch ?? fetch)(`https://${host}/wday/cxs/${host.split(".")[0]}/${site}/jobs`, {
      method: "POST",
      headers: { "user-agent": UA, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ appliedFacets: {}, limit: PAGE_SIZE, offset: page * PAGE_SIZE, searchText: "" }),
    });
    if (!res.ok) throw new Error(`workday ${host}: HTTP ${res.status}`);
    const body = (await res.json()) as { total?: number; jobPostings?: WdPosting[] };
    total = body.total ?? 0;
    for (const p of body.jobPostings ?? []) {
      const loc = p.locations?.map((l) => l.name).filter(Boolean).join(", ")
        ?? p.bulletFields?.locations?.join(", ")
        ?? "";
      jobs.push({
        externalId: p.externalPath ?? "",
        title: p.title?.trim() ?? "",
        locationText: loc,
        url: p.externalPath ? `https://${host}/en-US/${site}${p.externalPath}` : "",
      });
    }
    if ((body.jobPostings ?? []).length === 0) break;
  }
  return jobs;
}

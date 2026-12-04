import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

const PAGE_SIZE = 20;
// Workday sorts newest-first; paging 200 deep nightly catches new EU roles
// while staying inside the free-tier subrequest budget (50/invocation).
const MAX_PAGES = 10;
// Per-posting detail calls (for "N Locations" placeholders) per invocation.
// 10 list pages + 20 detail calls stays well under the ~50 subrequest budget.
const MAX_DETAIL_CALLS = 20;

export interface WdPosting {
  title?: string;
  externalPath?: string;
  // Real CXS list shape: a single string, e.g. "Germany, Munich" or "2 Locations".
  locationsText?: string;
  // Tolerated legacy/alternate shapes.
  locations?: { name?: string }[];
  bulletFields?: string[] | { locations?: string[] };
}

export interface WdDetail {
  jobPostingInfo?: { location?: string; additionalLocations?: string[] };
}

export function isMultiLocationPlaceholder(s: string): boolean {
  return /^\d+\s+locations?$/i.test(s.trim());
}

export function listLocation(p: WdPosting): string {
  if (typeof p.locationsText === "string" && p.locationsText.trim()) return p.locationsText.trim();
  const fromArr = p.locations?.map((l) => l.name).filter(Boolean).join(", ");
  if (fromArr) return fromArr;
  const bf = p.bulletFields;
  if (bf && !Array.isArray(bf) && bf.locations?.length) return bf.locations.join(", ");
  return "";
}

export function detailLocation(d: WdDetail): string {
  const i = d.jobPostingInfo;
  if (!i) return "";
  return [i.location, ...(i.additionalLocations ?? [])].filter(Boolean).join(", ");
}

export function mapPosting(p: WdPosting, host: string, site: string, locationOverride?: string): RawJob {
  return {
    externalId: p.externalPath ?? "",
    title: p.title?.trim() ?? "",
    locationText: locationOverride || listLocation(p),
    url: p.externalPath ? `https://${host}/en-US/${site}${p.externalPath}` : "",
  };
}

// Workday CXS POST search. Config carries host and site, e.g.
// { "host": "nvidia.wd5.myworkdayjobs.com", "site": "NVIDIAExternalCareerSite" }.
export async function fetchWorkday(opts: { config?: Record<string, unknown>; fetch?: typeof fetch }): Promise<RawJob[]> {
  const host = String(opts.config?.host ?? "");
  const site = String(opts.config?.site ?? "");
  if (!host || !site) throw new Error(`workday: missing host/site config`);
  const tenant = host.split(".")[0];
  let detailCalls = 0;
  const jobs: RawJob[] = [];
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && jobs.length < total; page++) {
    const res = await (opts.fetch ?? fetch)(`https://${host}/wday/cxs/${tenant}/${site}/jobs`, {
      method: "POST",
      headers: { "user-agent": UA, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ appliedFacets: {}, limit: PAGE_SIZE, offset: page * PAGE_SIZE, searchText: "" }),
    });
    if (!res.ok) throw new Error(`workday ${host}: HTTP ${res.status}`);
    const body = (await res.json()) as { total?: number; jobPostings?: WdPosting[] };
    total = body.total ?? 0;
    for (const p of body.jobPostings ?? []) {
      let override: string | undefined;
      const lt = listLocation(p);
      if (p.externalPath && (!lt || isMultiLocationPlaceholder(lt)) && detailCalls < MAX_DETAIL_CALLS) {
        detailCalls++;
        try {
          const dr = await fetch(`https://${host}/wday/cxs/${tenant}/${site}${p.externalPath}`, {
            headers: { "user-agent": UA, accept: "application/json" },
          });
          if (dr.ok) override = detailLocation((await dr.json()) as WdDetail);
        } catch {
          // fall back to the list text
        }
      }
      jobs.push(mapPosting(p, host, site, override));
    }
    if ((body.jobPostings ?? []).length === 0) break;
  }
  return jobs;
}

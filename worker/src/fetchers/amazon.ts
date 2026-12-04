import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

// EU/EEA + UK + Switzerland ISO-3166-1 alpha-3 codes, per the tiered Europe scope.
const EU_COUNTRIES = [
  "PRT", "IRL", "GBR", "NLD", "ESP", "FRA", "DEU", "BEL", "LUX", "ITA",
  "AUT", "SWE", "DNK", "FIN", "POL", "CZE", "SVK", "HUN", "ROU", "BGR",
  "HRV", "SVN", "EST", "LVA", "LTU", "GRC", "PRT", "CYP", "MLT", "NOR",
  "CHE", "ISL", "LIE",
];

const PAGE_SIZE = 100;
const MAX_PAGES = 5;

interface AmazonJob {
  id: string;
  title: string;
  job_path?: string;
  normalized_location?: string;
  location?: string;
}

// amazon.jobs search.json honors normalized_country_code[] filters (verified:
// PRT+IRL returns 211 hits vs global board). Page by offset+result_limit.
export async function fetchAmazon(opts: { slug?: string; fetch?: typeof fetch }): Promise<RawJob[]> {
  const countries = [...new Set(EU_COUNTRIES)].map((c) => `normalized_country_code[]=${c}`).join("&");
  const jobs: RawJob[] = [];
  let total = Infinity;
  for (let page = 0; page < MAX_PAGES && jobs.length < total; page++) {
    const url = `https://www.amazon.jobs/en/search.json?result_limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}&${countries}`;
    const res = await (opts.fetch ?? fetch)(url, { headers: { "user-agent": UA, accept: "application/json" } });
    if (!res.ok) throw new Error(`amazon: HTTP ${res.status}`);
    const body = (await res.json()) as { hits?: number; jobs?: AmazonJob[]; error?: unknown };
    if (body.error) throw new Error(`amazon: API error ${JSON.stringify(body.error).slice(0, 80)}`);
    total = body.hits ?? 0;
    for (const j of body.jobs ?? []) {
      jobs.push({
        externalId: j.id,
        title: j.title?.trim() ?? "",
        locationText: j.normalized_location ?? j.location ?? "",
        url: j.job_path ? `https://www.amazon.jobs${j.job_path}` : `https://www.amazon.jobs/en/jobs/${j.id}`,
      });
    }
    if ((body.jobs ?? []).length === 0) break;
  }
  return jobs;
}

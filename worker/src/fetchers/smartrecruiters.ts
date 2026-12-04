import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

export interface FetchOptions {
  slug: string;
  config?: Record<string, unknown>;
  fetch?: typeof fetch;
}

interface SRPosting {
  id: string;
  name: string;
  location?: { city?: string; country?: string; remote?: boolean; region?: string };
  releasedDate?: string;
}

// SmartRecruiters paged at 100 (measured 0.7 MB / page).
export async function fetchSmartrecruiters(opts: FetchOptions): Promise<RawJob[]> {
  const out: RawJob[] = [];
  const limit = 100;
  const seenIds = new Set<string>();
  for (let offset = 0; offset < 50 * limit; offset += limit) {
    const res = await (opts.fetch ?? fetch)(
      `https://api.smartrecruiters.com/v1/companies/${opts.slug}/postings?limit=${limit}&offset=${offset}`,
      { headers: { "user-agent": UA, accept: "application/json" } }
    );
    if (!res.ok) throw new Error(`smartrecruiters ${opts.slug}: HTTP ${res.status}`);
    const json = (await res.json()) as { content?: SRPosting[] };
    const page = json.content ?? [];
    let progressed = false;
    for (const p of page) {
      if (seenIds.has(p.id)) continue;
      seenIds.add(p.id);
      progressed = true;
      const loc = p.location?.remote
        ? `Remote (${p.location?.region ?? "Global"})`
        : [p.location?.city, p.location?.country].filter(Boolean).join(", ");
      out.push({
        externalId: p.id,
        title: p.name,
        locationText: loc,
        url: `https://jobs.smartrecruiters.com/${opts.slug}/${p.id}`,
      });
    }
    if (page.length < limit || !progressed) break;
  }
  return out;
}

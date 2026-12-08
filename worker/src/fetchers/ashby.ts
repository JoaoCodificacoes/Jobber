import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

export interface FetchOptions {
  slug: string;
  config?: Record<string, unknown>;
  fetch?: typeof fetch;
}

interface AshbySecondary {
  location?: string;
  address?: { postalAddress?: { addressCountry?: string } };
}

interface AshbyJob {
  id: string;
  title: string;
  publishedAt?: string | null;
  location?: string | null;
  secondaryLocations?: AshbySecondary[];
  jobUrl?: string;
  department?: string | null;
  descriptionPlain?: string;
}

// Ashby posting API: ~0.14 MB, measured 0.5 ms CPU (HANDOFF.md).
// The location field is a bare city (e.g. "Paris"); secondaryLocations
// carry structured country data. We join them so the resolver can use
// both city and country names (DESIGN.md §3 multi-location rule).
export async function fetchAshby(opts: FetchOptions): Promise<RawJob[]> {
  const res = await (opts.fetch ?? fetch)(`https://api.ashbyhq.com/posting-api/job-board/${opts.slug}`, {
    headers: { "user-agent": UA, accept: "application/json" },
  });
  if (!res.ok) throw new Error(`ashby ${opts.slug}: HTTP ${res.status}`);
  const json = (await res.json()) as { jobs?: AshbyJob[] };
  const jobs = json.jobs ?? [];
  return jobs.map((j) => {
    const parts: string[] = [];
    if (j.location) parts.push(j.location);
    for (const sec of j.secondaryLocations ?? []) {
      const country = sec.address?.postalAddress?.addressCountry;
      parts.push(sec.location ? `${sec.location}${country ? ", " + country : ""}` : (country ?? ""));
    }
    return {
      externalId: j.id,
      title: j.title,
      locationText: parts.join("; "),
      url: j.jobUrl ?? `https://jobs.ashbyhq.com/${opts.slug}/${j.id}`,
      description: j.descriptionPlain
        ? j.descriptionPlain.slice(0, 5000)
        : (j.department ? `[${j.department}]` : undefined),
      publishedAt: j.publishedAt ? Math.floor(new Date(j.publishedAt).getTime() / 1000) : null,
    };
  });
}

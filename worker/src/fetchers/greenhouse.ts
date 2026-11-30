import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

export interface FetchOptions {
  slug: string;
  config?: { fetchOffices?: boolean };
}

interface GHJob {
  id: number;
  title: string;
  location?: { name?: string } | null;
  absolute_url: string;
  offices?: { name?: string }[];
}

// Greenhouse board API without content: ~0.5 MB, measured 1.4 ms CPU.
// Boards that hide the city in offices (Cloudflare, Datadog) need the
// /offices call — config.fetchOffices (measured 3.9 ms total).
export async function fetchGreenhouse(opts: FetchOptions): Promise<RawJob[]> {
  const res = await fetch(
    `https://boards-api.greenhouse.io/v0/boards/${opts.slug}/jobs?content=false`,
    { headers: { "user-agent": UA, accept: "application/json" } }
  );
  if (!res.ok) throw new Error(`greenhouse ${opts.slug}: HTTP ${res.status}`);
  const json = (await res.json()) as { jobs?: GHJob[] };

  let officeByJob: Map<string, string> | null = null;
  if (opts.config?.fetchOffices && json.jobs?.length) {
    const officeRes = await fetch(
      `https://boards-api.greenhouse.io/v0/boards/${opts.slug}/offices`,
      { headers: { "user-agent": UA, accept: "application/json" } }
    );
    if (officeRes.ok) {
      const officesJson = (await officeRes.json()) as {
        offices?: { name?: string; child_offices?: { name?: string }[] }[];
      };
      const names = (officesJson.offices ?? []).map((o) => o.name).filter(Boolean) as string[];
      officeByJob = new Map(names.map((n) => [n.toLowerCase(), n]));
    }
  }

  return (json.jobs ?? []).map((j) => {
    let location = j.location?.name ?? "";
    if (officeByJob && officeByJob.size > 0 && !location.trim()) {
      const joined = (j.offices ?? []).map((o) => o.name ?? "").filter(Boolean).join(", ");
      location = joined || location;
    }
    return {
      externalId: String(j.id),
      title: j.title,
      locationText: location,
      url: j.absolute_url,
    };
  });
}

import type { RawJob } from "../types.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64 x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export interface FetchOptions {
  slug: string;
  config?: { fetchOffices?: boolean };
  proxy?: { scrapingantApiKey?: string; scraperApiKey?: string };
}

interface GHJob {
  id: number;
  title: string;
  location?: { name?: string } | null;
  absolute_url: string;
  offices?: { name?: string }[];
}

// boards-api.greenhouse.io blocks ALL datacenter egress (verified from
// Cloudflare Workers, GitHub Actions/Azure, and sandbox IPs: 404 shell).
// Greenhouse boards therefore route through a residential proxy when a key
// is configured (ScrapingAnt browser=false = 1 credit/req, ~42 boards/day;
// pattern proven in the user's hsn-scraper). Without a key: direct fetch,
// expected to fail with a clear error in the runs audit.
function proxied(target: string, proxy?: FetchOptions["proxy"]): string {
  if (proxy?.scrapingantApiKey) {
    // proxy_type defaults to datacenter, which Greenhouse also blocks;
    // residential is required.
    return `https://api.scrapingant.com/v2/general?url=${encodeURIComponent(target)}&x-api-key=${proxy.scrapingantApiKey}&browser=true&proxy_type=residential&wait_for_selector=body`;
  }
  if (proxy?.scraperApiKey) {
    return `http://api.scraperapi.com?api_key=${proxy.scraperApiKey}&url=${encodeURIComponent(target)}`;
  }
  return target;
}

async function ghFetch(
  url: string,
  proxy?: FetchOptions["proxy"]
): Promise<{ ok: boolean; status: number; json?: unknown; detail?: string }> {
  const res = await fetch(proxied(url, proxy), { headers: { "user-agent": UA, accept: "application/json" } });
  const text = await res.text();
  // ScrapingAnt returns outer 200 with the target status in Ant-page-status-code.
  const targetStatus = res.headers.get("ant-page-status-code") ?? String(res.status);
  try {
    return { ok: true, status: res.status, json: JSON.parse(text) };
  } catch {
    return { ok: false, status: Number(targetStatus) || 502, detail: text.slice(0, 140).replace(/\s+/g, " ") };
  }
}

// Greenhouse board API without content: ~0.5 MB, measured 1.4 ms CPU.
// Boards that hide the city in offices (Cloudflare, Datadog) need the
// /offices call — config.fetchOffices (measured 3.9 ms total).
export async function fetchGreenhouse(opts: FetchOptions): Promise<RawJob[]> {
  const jobsRes = await ghFetch(
    `https://boards-api.greenhouse.io/v0/boards/${opts.slug}/jobs?content=false`,
    opts.proxy
  );
  if (!jobsRes.ok || !jobsRes.json) {
    throw new Error(`greenhouse ${opts.slug}: HTTP ${jobsRes.status}${jobsRes.detail ? ` — ${jobsRes.detail}` : " (datacenter-egress blocked; needs residential proxy)"}`);
  }
  const json = jobsRes.json as { jobs?: GHJob[] };

  let officeNames: string[] = [];
  if (opts.config?.fetchOffices && json.jobs?.length) {
    const officesRes = await ghFetch(
      `https://boards-api.greenhouse.io/v0/boards/${opts.slug}/offices`,
      opts.proxy
    );
    if (officesRes.ok) {
      const officesJson = officesRes.json as { offices?: { name?: string }[] };
      officeNames = (officesJson.offices ?? []).map((o) => o.name ?? "").filter(Boolean);
    }
  }

  return (json.jobs ?? []).map((j) => {
    let location = j.location?.name ?? "";
    if (officeNames.length > 0 && !location.trim()) {
      location = (j.offices ?? []).map((o) => o.name ?? "").filter(Boolean).join(", ");
    }
    return {
      externalId: String(j.id),
      title: j.title,
      locationText: location,
      url: j.absolute_url,
    };
  });
}

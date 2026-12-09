import type { RawJob } from "../types.js";
import { htmlToText } from "../text.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export interface FetchOptions {
  slug: string;
  config?: { fetchOffices?: boolean };
  proxy?: { scrapingantApiKey?: string; scraperApiKey?: string };
  fetch?: typeof fetch;
}

interface EmbeddedJob {
  id: number;
  title: string;
  location?: string;
  absolute_url: string;
  updated_at?: number | string; // ISO timestamp or epoch seconds (board update/repost time)
  offices?: { name?: string }[];
}

// boards-api.greenhouse.io blocks ALL datacenter and proxy egress (verified:
// Cloudflare Workers, GitHub Actions, ScrapingAnt datacenter AND residential).
// BUT job-boards.greenhouse.io — the SSR board page — applies no IP block and
// embeds the first page of the job list as JSON in the HTML
// ("total":N,"total_pages":M,"data":[...]). We extract that and paginate
// with ?page=N. Same fields as the API: id, title, location, absolute_url.
// No proxy, no credits, one request per page.

function extractEmbeddedArray(html: string, marker: string): { total: number; totalPages: number; jobs: EmbeddedJob[] } | null {
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) return null;
  const arrayStart = html.indexOf("[", markerIdx);
  if (arrayStart === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = arrayStart; i < html.length; i++) {
    const ch = html[i];
    if (escaped) { escaped = false; continue; }
    if (ch === "\\") { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "[") depth++;
    if (ch === "]") {
      depth--;
      if (depth === 0) {
        try {
          const jobs = JSON.parse(html.slice(arrayStart, i + 1)) as EmbeddedJob[];
          const total = Number(/"total":(\d+)/.exec(html.slice(Math.max(0, markerIdx - 200), markerIdx))?.[1] ?? jobs.length);
          const totalPages = Number(/"total_pages":(\d+)/.exec(html.slice(Math.max(0, markerIdx - 200), markerIdx))?.[1] ?? 1);
          return { total, totalPages, jobs };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function fetchBoardPage(
  slug: string,
  page: number,
  mode: "board" | "embed",
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const base =
    mode === "board"
      ? `https://job-boards.greenhouse.io/${slug}`
      : `https://job-boards.greenhouse.io/embed/job_board?for=${slug}`;
  const url = page === 1 ? base : `${base}${base.includes("?") ? "&" : "?"}page=${page}`;
  const res = await fetchImpl(url, { headers: { "user-agent": UA, accept: "text/html" } });
  if (!res.ok) throw new Error(`greenhouse ${slug} ${mode} page ${page}: HTTP ${res.status}`);
  return await res.text();
}

export async function fetchGreenhouse(opts: FetchOptions): Promise<RawJob[]> {
  // Two board templates exist: the SSR page embeds job data; the older SPA
  // template does not, but /embed/job_board?for=slug always does (verified:
  // adyen/deliveroo on the page, cloudflare 538 / datadog 392 via embed).
  let first = await fetchBoardPage(opts.slug, 1, "board", opts.fetch);
  let embedded = extractEmbeddedArray(first, '"data":');
  if (!embedded) {
    first = await fetchBoardPage(opts.slug, 1, "embed", opts.fetch);
    embedded = extractEmbeddedArray(first, '"data":');
  }
  if (!embedded) throw new Error(`greenhouse ${opts.slug}: no embedded job data in board or embed page`);
  const mode = first.includes("/embed/job_board") ? "embed" : "board";
  const pages: string[] = [first];
  const maxPages = Math.min(embedded.totalPages, 20);
  for (let p = 2; p <= maxPages; p++) {
    pages.push(await fetchBoardPage(opts.slug, p, mode, opts.fetch));
  }

  const out: RawJob[] = [];
  const seen = new Set<string>();
  for (const html of pages) {
    const data = html === first ? embedded : extractEmbeddedArray(html, '"data":');
    if (!data) continue;
    for (const j of data.jobs) {
      if (seen.has(String(j.id))) continue;
      seen.add(String(j.id));
      let location = j.location ?? "";
      if (opts.config?.fetchOffices && !location.trim()) {
        location = (j.offices ?? []).map((o) => o.name ?? "").filter(Boolean).join(", ");
      }
      out.push({
        externalId: String(j.id),
        title: j.title,
        locationText: location,
        url: j.absolute_url,
        publishedAt: j.updated_at
          ? Math.floor(
              typeof j.updated_at === "string"
                ? new Date(j.updated_at).getTime()
                : j.updated_at * 1000
            )
          : null,
      });
    }
  }
  return out;
}

// Per-job description: the SSR job page embeds the full posting as JSON
// ("content":"<p>…</p>"), unblocked like the board pages. Fetched only for
// new jobs that pass filters (DESIGN.md: descriptions cost a request each;
// the caller passes a budget-counting fetch to stay inside the 50-subrequest limit).
export async function fetchGreenhouseJobDescription(
  slug: string,
  jobId: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | undefined> {
  const res = await fetchImpl(`https://job-boards.greenhouse.io/${slug}/jobs/${jobId}`, {
    headers: { "user-agent": UA, accept: "text/html" },
  });
  if (!res.ok) return undefined;
  const html = await res.text();
  const marker = '"content":"';
  const idx = html.indexOf(marker);
  if (idx === -1) return undefined;
  const start = idx + marker.length;
  let i = start;
  let escaped = false;
  while (i < html.length) {
    const ch = html[i];
    if (escaped) { escaped = false; i++; continue; }
    if (ch === "\\") { escaped = true; i++; continue; }
    if (ch === '"') break;
    i++;
  }
  try {
    const htmlContent = JSON.parse('"' + html.slice(start, i) + '"') as string;
    const text = htmlToText(htmlContent);
    return text.slice(0, 5000) || undefined;
  } catch {
    return undefined;
  }
}

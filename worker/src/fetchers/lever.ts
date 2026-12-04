import type { RawJob } from "../types.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

export interface FetchOptions {
  slug: string;
  config?: Record<string, unknown>;
  fetch?: typeof fetch;
}

interface LeverPosting {
  id: string;
  text: string;
  categories?: { location?: string };
  hostedUrl: string;
}

// Lever's postings API ignores `offset` (verified: same page for any offset),
// but returns the full list in a single request when `limit` is omitted.
export async function fetchLever(opts: FetchOptions): Promise<RawJob[]> {
  const res = await (opts.fetch ?? fetch)(`https://api.lever.co/v0/postings/${opts.slug}?mode=json`, {
    headers: { "user-agent": UA, accept: "application/json" },
  });
  if (!res.ok) throw new Error(`lever ${opts.slug}: HTTP ${res.status}`);
  const postings = (await res.json()) as LeverPosting[];
  if (!Array.isArray(postings)) throw new Error(`lever ${opts.slug}: unexpected shape`);
  return postings.map((p) => ({
    externalId: p.id,
    title: p.text,
    locationText: p.categories?.location ?? "",
    url: p.hostedUrl,
  }));
}

import type { RawJob } from "../types.js";
import { htmlToText } from "../text.js";

const UA = "jobber/0.2 (+https://github.com/JoaoCodificacoes/Jobber)";

export interface FetchOptions {
  slug: string;
  config?: Record<string, unknown>;
  fetch?: typeof fetch;
}

export interface LeverPosting {
  id: string;
  text: string;
  createdAt?: number; // epoch milliseconds
  categories?: { location?: string };
  hostedUrl: string;
  descriptionPlain?: string;
  description?: string;
  lists?: { text?: string; content?: string }[];
  additionalPlain?: string;
  additional?: string;
}

const DESCRIPTION_CAP = 5000;

// Pure mapper: Lever's ?mode=json already carries the full posting text.
export function leverPostingToRawJob(p: LeverPosting): RawJob {
  const parts: string[] = [];
  const main = p.descriptionPlain?.trim() || (p.description ? htmlToText(p.description) : "");
  if (main) parts.push(main);
  for (const l of p.lists ?? []) {
    const body = l.content ? htmlToText(l.content) : "";
    const head = l.text ? htmlToText(l.text) : "";
    const section = [head, body].filter(Boolean).join("\n");
    if (section) parts.push(section);
  }
  const extra = p.additionalPlain?.trim() || (p.additional ? htmlToText(p.additional) : "");
  if (extra) parts.push(extra);
  const description = parts.join("\n\n").slice(0, DESCRIPTION_CAP);
  return {
    externalId: p.id,
    title: p.text,
    locationText: p.categories?.location ?? "",
    url: p.hostedUrl,
    ...(description ? { description } : {}),
    publishedAt: p.createdAt ? Math.floor(p.createdAt / 1000) : null,
  };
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
  return postings.map(leverPostingToRawJob);
}

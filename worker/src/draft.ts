import type { CvDoc } from "./cv/doc.js";
import { docSkills } from "./cv/doc.js";
import { tokenize } from "./match.js";

interface AiLike {
  run(model: string, inputs: Record<string, unknown>): Promise<{
    response?: string;
    choices?: { message?: { content?: string } }[];
  }>;
}

const MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

export interface DraftContext {
  company: string;
  title: string;
  location: string;
  description?: string;
  /** JD requirements from the job's score (match_json); preferred over the raw JD. */
  requirements?: string[];
}

const SYSTEM_PROMPT =
  "You tailor a CV for one job. Use ONLY the candidate facts given. Never invent employers, metrics, tools, or experience. If a claim would need information not in the facts, write [UNSUPPORTED] instead of inventing. Return STRICT JSON only, no markdown fences, matching exactly: {\"summary\":\"3-4 sentences\",\"skills_order\":[],\"skills_promotions\":[]}. summary: 3-4 tailored sentences. skills_order: the listed skills, best-match-first for this job (names exactly as listed, never new ones). skills_promotions: up to 5 listed skills most worth surfacing for this job.";

const clipText = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * The compact candidate brief the tailoring model sees. The model only writes
 * a summary and orders skills, so it needs the headline facts and the few
 * bullets that matter for THIS job — not the whole CV (the body is copied
 * from the stored document, never regenerated).
 */
export function candidateBrief(doc: CvDoc, job: DraftContext, opts: { highlights?: number } = {}): string {
  const jdTerms = new Set(tokenize(`${job.title} ${(job.requirements ?? []).join(" ")} ${job.description ?? ""}`));
  const roles: string[] = [];
  const edu: string[] = [];
  const bullets: { text: string; score: number; order: number }[] = [];
  let summary = "";
  for (const s of doc.sections) {
    if (s.kind === "summary" && s.text) summary = s.text;
    for (const e of s.entries ?? []) {
      if (s.kind === "experience") roles.push(`${e.title}${e.sub ? ` @ ${e.sub}` : ""}${e.right ? ` (${e.right})` : ""}`);
      if (s.kind === "education") edu.push(`${e.sub ? `${e.sub} @ ` : ""}${e.title}`);
      if (s.kind === "experience" || s.kind === "projects") {
        for (const b of e.bullets) {
          const toks = tokenize(b);
          const hits = toks.filter((t) => jdTerms.has(t)).length;
          bullets.push({ text: b, score: hits + (s.kind === "experience" ? 0.25 : 0), order: bullets.length });
        }
      }
    }
  }
  const top = bullets
    .filter((b) => b.score > 0.25)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, opts.highlights ?? 6)
    .map((b) => `- ${clipText(b.text, 220)}`);
  const skills = [...new Map(docSkills(doc).map((k) => [k.toLowerCase(), k])).values()].slice(0, 80);
  return [
    summary && `Current summary: ${clipText(summary, 500)}`,
    roles.length && `Roles: ${roles.slice(0, 6).join("; ")}`,
    edu.length && `Education: ${edu.slice(0, 3).join("; ")}`,
    top.length && `Highlights most relevant to this job:\n${top.join("\n")}`,
    skills.length && `Skills: ${skills.join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** What the job asks for: scored requirements when known, else a short JD excerpt. */
export function jobBrief(job: DraftContext): string {
  const reqs = (job.requirements ?? []).map((r) => r.trim()).filter(Boolean).slice(0, 14);
  if (reqs.length) return `What the job asks for: ${reqs.join("; ")}`;
  const jd = (job.description ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return jd ? `Job description (excerpt): ${clipText(jd, 1200)}` : "";
}

// Shared by the free Workers AI default and BYOK providers (byok.ts).
export function buildPrompt(doc: CvDoc, job: DraftContext): { system: string; user: string } {
  return {
    system: SYSTEM_PROMPT,
    user: `Job: ${job.title} at ${job.company} (${job.location})\n${jobBrief(job)}\n\nCandidate facts (the ONLY facts you may use):\n${candidateBrief(doc, job)}`,
  };
}

// Tailored summary; the AI may use ONLY the provided facts and must mark
// anything it cannot source with [UNSUPPORTED] (DESIGN.md §5 prompt rule).
// Works for any person: the prompt contains whatever facts exist, nothing
// is hardcoded about any individual.
export interface TailorPatch {
  summary: string;
  unsupported: boolean;
  skills_order: string[];
  skills_promotions: string[];
}

/** Strips [UNSUPPORTED] markers; flags whether any were present (D3). */
export function cleanSummary(text: string): { summary: string; unsupported: boolean } {
  const unsupported = /\[UNSUPPORTED\]/i.test(text);
  const summary = text
    .replace(/\[UNSUPPORTED\]/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,;:.])/g, "$1")
    .trim()
    .replace(/\s+,/g, ",")
    .replace(/[,;]$/g, "")
    .trim();
  return { summary, unsupported };
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) .map((x) => String(x).trim()) : [];
}

/**
 * Parses a tailoring reply. Accepts the STRICT JSON shape
 * ({summary, skills_order, skills_promotions}) and degrades gracefully to a
 * plain-text summary (older models / fenced output) — never throws.
 */
export function parseTailorResponse(text: string): TailorPatch {
  const raw = text.trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
      if (parsed && typeof parsed.summary === "string") {
        const cleaned = cleanSummary(parsed.summary.replace(/^["']|["']$/g, ""));
        return {
          summary: cleaned.summary,
          unsupported: cleaned.unsupported,
          skills_order: stringList(parsed.skills_order),
          skills_promotions: stringList(parsed.skills_promotions),
        };
      }
    } catch {
      /* fall through to plain-text handling */
    }
  }
  const cleaned = cleanSummary(raw.replace(/^["']|["']$/g, ""));
  return { summary: cleaned.summary, unsupported: cleaned.unsupported, skills_order: [], skills_promotions: [] };
}

export async function tailorSummary(
  ai: AiLike,
  doc: CvDoc,
  job: DraftContext
): Promise<TailorPatch> {
  const { system, user } = buildPrompt(doc, job);
  const res = await ai.run(MODEL, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  const text = res.response ?? res.choices?.[0]?.message?.content ?? "";
  return parseTailorResponse(text);
}

export function esc(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Only absolute http(s) URLs may become an href; anything else is "#". */
export function safeUrl(u: string): string {
  try {
    const x = new URL(String(u));
    return x.protocol === "http:" || x.protocol === "https:" ? x.href : "#";
  } catch {
    return "#";
  }
}

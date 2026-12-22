import type { CvFacts } from "./facts.js";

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
}

const SYSTEM_PROMPT =
  "You tailor a CV for one job. Use ONLY the facts given, whatever their shape. Never invent employers, metrics, tools, or experience. If a claim would need information not in the facts, write [UNSUPPORTED] instead of inventing. Return STRICT JSON only, no markdown fences, matching exactly: {\"summary\":\"3-4 sentences\",\"skills_order\":[],\"skills_promotions\":[]}. summary: 3-4 tailored sentences. skills_order: the skills from the facts, ordered best-match-first for this job (list ONLY skill names that appear in the facts, never add new ones). skills_promotions: up to 5 facts skill names most worth surfacing for this job.";

// Shared by the free Workers AI default and BYOK providers (byok.ts).
export function buildPrompt(
  facts: Record<string, unknown>,
  job: DraftContext
): { system: string; user: string } {
  return {
    system: SYSTEM_PROMPT,
    user: `Job: ${job.title} at ${job.company} (${job.location})\n${job.description ? `Job description: ${job.description.slice(0, 2500)}` : ""}\n\nFacts:\n${JSON.stringify(facts)}`,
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
  facts: Record<string, unknown>,
  job: DraftContext
): Promise<TailorPatch> {
  const { system, user } = buildPrompt(facts, job);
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

// ---- Generic CV rendering -------------------------------------------------
// The renderer knows nothing about any person. It renders whatever the facts
// object contains:
//   name, contact{} -> header
//   summary_signal  -> optional baseline line (AI summary replaces it)
//   sections: [ { heading, entries: [ { left, right, sub, bullets[] } ] } ]
//   skills:  { Group: [..] } or [..] -> skills section (any groups)
// Any CV shape can be projected into this: the extractor owns the mapping.
// ---------------------------------------------------------------------------

interface Entry {
  left: string;
  right?: string;
  sub?: string;
  subRight?: string;
  bullets?: string[];
}

export function normalizeFactsToSections(facts: Record<string, unknown>): {
  heading: string;
  entries: Entry[];
}[] {
  const out: { heading: string; entries: Entry[] }[] = [];
  const explicit = facts.sections as { heading: string; entries: Entry[] }[] | undefined;
  if (Array.isArray(explicit)) {
    for (const s of explicit) {
      if (s && Array.isArray(s.entries)) out.push({ heading: String(s.heading), entries: s.entries });
    }
    return out;
  }
  // Fallback: project common shapes (experience, education, projects) if present.
  // Jake's shape (D2): the sub-line carries company | location for experience
  // entries — never a full skill dump — and the stack join for projects.
  const project = (key: string, heading: string) => {
    const arr = facts[key] as Record<string, unknown>[] | undefined;
    if (!Array.isArray(arr)) return;
    const entries = arr.map((e) => ({
      left: String(e.role ?? e.title ?? e.degree ?? e.name ?? ""),
      right: typeof e.dates === "string" ? e.dates : undefined,
      sub:
        key === "education"
          ? String(e.school ?? "") || undefined
          : key === "experience"
            ? String(e.company ?? e.employer ?? "") || undefined
            : Array.isArray(e.stack)
              ? (e.stack as unknown[]).map(String).join(", ") || undefined
              : undefined,
      subRight: typeof e.location === "string" && e.location ? e.location : undefined,
      bullets: Array.isArray(e.bullets) ? e.bullets.map(String) : undefined,
    }));
    out.push({ heading, entries });
  };
  project("experience", "Experience");
  project("projects", "Projects");
  project("education", "Education");
  return out;
}

function renderSkills(
  facts: Record<string, unknown>,
  opts?: { skillsOrder?: string[] }
): string {
  const skills = facts.skills as Record<string, string[]> | string[] | undefined;
  if (!skills) return "";
  const rank = new Map((opts?.skillsOrder ?? []).map((s, i) => [s.toLowerCase(), i]));
  const ordered = (items: string[]) =>
    items
      .map((it, i) => ({ it, i, r: rank.get(it.toLowerCase()) ?? Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.it);
  if (Array.isArray(skills)) {
    return `<p><strong>Languages:</strong> ${esc(ordered(skills).join(", "))}</p>`;
  }
  return Object.entries(skills)
    .filter(([, v]) => Array.isArray(v))
    .map(
      ([group, items]) =>
        `<p><strong>${esc(group.replace(/_/g, " "))}:</strong> ${esc(ordered((items as string[]).map(String)).join(", "))}</p>`
    )
    .join("");
}

export interface RenderOptions {
  provider?: string;
  untailored?: boolean;
  unsupported?: boolean;
  skillsOrder?: string[];
  selectedBullets?: Set<string>;
  coverageNote?: string;
}

export function renderCvHtml(
  facts: Record<string, unknown> & { name?: string; contact?: Record<string, string> },
  job: DraftContext,
  summary: string,
  opts?: RenderOptions
): string {
  const name = String(facts.name ?? "CV");
  const contact = facts.contact ?? {};
  const contactLine = Object.values(contact)
    .filter(Boolean)
    .map((c) => {
      const v = String(c);
      if (v.includes("@")) return `<a href="mailto:${esc(v)}">${esc(v)}</a>`;
      if (/^https?:\/\//i.test(v) && safeUrl(v) !== "#") return `<a href="${esc(safeUrl(v))}">${esc(v.replace(/^https?:\/\/(www\.)?/, ""))}</a>`;
      return esc(v);
    })
    .join(` <span class="sep">|</span> `);

  const sections = normalizeFactsToSections(facts)
    .filter((s) => s.entries.length > 0)
    .map((s) => {
      const keepBullets = (bullets?: string[]) =>
        bullets && opts?.selectedBullets ? bullets.filter((b) => opts.selectedBullets!.has(b)) : bullets;
      const entries = s.entries
        .map(
          (e) => `<div class="subheading">
<div class="row"><span class="hd-title">${esc(e.left)}</span><span class="hd-right">${esc(e.right ?? "")}</span></div>
${e.sub || e.subRight ? `<div class="row hd-sub"><span>${esc(e.sub ?? "")}</span><span>${esc(e.subRight ?? "")}</span></div>` : ""}
</div>${(() => { const kb = keepBullets(e.bullets); return kb?.length ? `<ul class="items">${kb.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""; })()}`
        )
        .join("");
      return `<section><h2>${esc(s.heading)}</h2>${entries}</section>`;
    })
    .join("");

  const skills = renderSkills(facts, { skillsOrder: opts?.skillsOrder });

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(name)} - CV</title>
<style>
/* Port of the user's LaTeX CV (article + titlesec + enumitem, Jake's-resume
   layout): A4 paper, 12.7mm (0.5in) margins, Latin Modern-ish serif, small-caps
   section headings with a full-width rule, two-line subheadings, itemize
   bullets. */
@page { size: A4; margin: 12.7mm; }
* { box-sizing: border-box; }
body {
  font-family: "Latin Modern Roman", "CMU Serif", "Computer Modern", Georgia, "Times New Roman", serif;
  font-size: 10.5pt;
  color: #000;
  line-height: 1.35;
  margin: 0;
  text-align: left;
}
h1 { font-size: 22pt; font-weight: 700; font-variant: small-caps; letter-spacing: 0.5pt; text-align: center; margin: 0 0 4pt; }
.contact { text-align: center; font-size: 9pt; margin: 0 0 8pt; }
.contact a { color: #000; text-decoration: none; }
.contact .sep { margin: 0 4pt; }
h2 {
  font-size: 13pt; font-weight: 700; font-variant: small-caps;
  letter-spacing: 1pt; margin: 10pt 0 4pt;
  border-bottom: 0.9pt solid #000; padding-bottom: 2pt;
}
p { margin: 3pt 0; }
.row { display: flex; justify-content: space-between; align-items: baseline; gap: 12pt; width: 100%; }
.subheading { margin: 2pt 0 3pt; page-break-inside: avoid; }
.hd-title { font-weight: 700; font-size: 10.5pt; }
.hd-right { font-size: 10.5pt; white-space: nowrap; }
.hd-sub { font-style: italic; font-size: 9.5pt; color: #111; margin-top: 1pt; }
ul.items { margin: 0 0 3pt 0; padding-left: 18pt; }
li { margin: 1.5pt 0; font-size: 10pt; }
section { page-break-inside: auto; }
.draft-note { font-size: 8pt; color: #666; margin-top: 12pt; border-top: 0.5pt solid #999; padding-top: 3pt; }
.unsupported-badge { font-size: 8.5pt; color: #8a1c1c; background: #f6e8e8; border: 0.5pt solid #c99; border-radius: 2pt; padding: 2pt 5pt; margin-top: 10pt; display: inline-block; }
</style></head>
<body>
<h1>${esc(name)}</h1>
${contactLine ? `<div class="contact">${contactLine}</div>` : ""}
<section><h2>Summary</h2><p>${esc(summary)}</p></section>
${sections}
${skills ? `<section><h2>Technical Skills</h2>${skills}</section>` : ""}
${opts?.unsupported ? `<p class="unsupported-badge">Some claims could not be sourced from your facts</p>` : ""}
<p class="draft-note">${opts?.untailored ? "Base CV generated from your saved facts. Review before sending." : `Draft tailored for: ${esc(job.title)} &mdash; ${esc(job.company)}.${opts?.provider ? ` Written with ${esc(opts.provider)}.` : ""}${opts?.coverageNote ? " " + esc(opts.coverageNote) : ""} DRAFT: review every line before sending.`}</p>
</body></html>`;
}

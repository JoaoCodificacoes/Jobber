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
  "You tailor a CV summary for one job. Use ONLY the facts given, whatever their shape. Never invent employers, metrics, tools, or experience. If a claim would need information not in the facts, write [UNSUPPORTED] instead of inventing. Output 3-4 sentences, no preamble, no markdown.";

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
export async function tailorSummary(
  ai: AiLike,
  facts: Record<string, unknown>,
  job: DraftContext
): Promise<{ summary: string; unsupported: boolean }> {
  const { system, user } = buildPrompt(facts, job);
  const res = await ai.run(MODEL, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  const text = res.response ?? res.choices?.[0]?.message?.content ?? "";
  const summary = text.trim().replace(/^["']|["']$/g, "");
  return { summary, unsupported: summary.includes("[UNSUPPORTED]") };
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
  const sub = (e: Record<string, unknown>) =>
    [e.company ?? e.employer, Array.isArray(e.stack) ? e.stack.join(", ") : e.stack]
      .filter((x) => typeof x === "string" && x)
      .join(" | ") || undefined;
  const project = (key: string, heading: string) => {
    const arr = facts[key] as Record<string, unknown>[] | undefined;
    if (!Array.isArray(arr)) return;
    out.push({
      heading,
      entries: arr.map((e) => ({
        left: String(e.role ?? e.title ?? e.degree ?? e.name ?? ""),
        right: typeof e.dates === "string" ? e.dates : undefined,
        sub: key === "education" ? String(e.school ?? "") || undefined : sub(e),
        subRight: [e.location].filter((x) => typeof x === "string" && x).join("") || undefined,
        bullets: Array.isArray(e.bullets) ? e.bullets.map(String) : undefined,
      })),
    });
  };
  project("experience", "Experience");
  project("projects", "Projects");
  project("education", "Education");
  return out;
}

function renderSkills(facts: Record<string, unknown>): string {
  const skills = facts.skills as Record<string, string[]> | string[] | undefined;
  if (!skills) return "";
  if (Array.isArray(skills)) {
    return `<p><strong>Languages:</strong> ${esc(skills.join(", "))}</p>`;
  }
  return Object.entries(skills)
    .filter(([, v]) => Array.isArray(v))
    .map(
      ([group, items]) =>
        `<p><strong>${esc(group.replace(/_/g, " "))}:</strong> ${esc((items as string[]).join(", "))}</p>`
    )
    .join("");
}

export function renderCvHtml(
  facts: Record<string, unknown> & { name?: string; contact?: Record<string, string> },
  job: DraftContext,
  summary: string,
  opts?: { provider?: string; untailored?: boolean }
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
      const entries = s.entries
        .map(
          (e) => `<div class="subheading">
<div class="row"><span class="hd-title">${esc(e.left)}</span><span class="hd-right">${esc(e.right ?? "")}</span></div>
${e.sub || e.subRight ? `<div class="row hd-sub"><span>${esc(e.sub ?? "")}</span><span>${esc(e.subRight ?? "")}</span></div>` : ""}
</div>${e.bullets?.length ? `<ul class="items">${e.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}`
        )
        .join("");
      return `<section><h2>${esc(s.heading)}</h2>${entries}</section>`;
    })
    .join("");

  const skills = renderSkills(facts);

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
</style></head>
<body>
<h1>${esc(name)}</h1>
${contactLine ? `<div class="contact">${contactLine}</div>` : ""}
<section><h2>Summary</h2><p>${esc(summary)}</p></section>
${sections}
${skills ? `<section><h2>Technical Skills</h2>${skills}</section>` : ""}
<p class="draft-note">${opts?.untailored ? "Base CV generated from your saved facts. Review before sending." : `Draft tailored for: ${esc(job.title)} &mdash; ${esc(job.company)}.${opts?.provider ? ` Written with ${esc(opts.provider)}.` : ""} DRAFT: review every line before sending.`}</p>
</body></html>`;
}

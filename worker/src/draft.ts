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

// Tailored summary; the AI may use ONLY the provided facts and must mark
// anything it cannot source with [UNSUPPORTED] (DESIGN.md §5 prompt rule).
// Works for any person: the prompt contains whatever facts exist, nothing
// is hardcoded about any individual.
export async function tailorSummary(
  ai: AiLike,
  facts: Record<string, unknown>,
  job: DraftContext
): Promise<{ summary: string; unsupported: boolean }> {
  const allowedFacts = JSON.stringify(facts);
  const res = await ai.run(MODEL, {
    messages: [
      {
        role: "system",
        content:
          "You tailor a CV summary for one job. Use ONLY the facts given, whatever their shape. Never invent employers, metrics, tools, or experience. If a claim would need information not in the facts, write [UNSUPPORTED] instead of inventing. Output 3-4 sentences, no preamble, no markdown.",
      },
      {
        role: "user",
        content: `Job: ${job.title} at ${job.company} (${job.location})\n${job.description ? `Job description: ${job.description.slice(0, 2500)}` : ""}\n\nFacts:\n${allowedFacts}`,
      },
    ],
  });
  const text = res.response ?? res.choices?.[0]?.message?.content ?? "";
  const summary = text.trim().replace(/^["']|["']$/g, "");
  return { summary, unsupported: summary.includes("[UNSUPPORTED]") };
}

function esc(s: string): string {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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
  // Fallback: project common shapes (education, projects, experience) if present.
  const project = (key: string, heading: string) => {
    const arr = facts[key] as Record<string, unknown>[] | undefined;
    if (!Array.isArray(arr)) return;
    out.push({
      heading,
      entries: arr.map((e) => ({
        left: String(e.degree ?? e.name ?? e.role ?? e.title ?? ""),
        right: typeof e.dates === "string" ? e.dates : undefined,
        sub: [e.school ?? e.company ?? e.employer, e.location]
          .filter((x) => typeof x === "string" && x)
          .join(" · ") || undefined,
        bullets: Array.isArray(e.bullets) ? e.bullets.map(String) : undefined,
      })),
    });
  };
  project("experience", "Experience");
  project("education", "Education");
  project("projects", "Projects");
  return out;
}

function renderSkills(facts: Record<string, unknown>): string {
  const skills = facts.skills as Record<string, string[]> | string[] | undefined;
  if (!skills) return "";
  if (Array.isArray(skills)) {
    return `<p>${esc(skills.join(", "))}</p>`;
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
  summary: string
): string {
  const name = String(facts.name ?? "CV");
  const contact = facts.contact ?? {};
  const contactLine = Object.values(contact)
    .filter(Boolean)
    .map((c) => {
      const v = String(c);
      const href = v.includes("@")
        ? "mailto:" + v
        : v.startsWith("http")
          ? v
          : "https://" + v;
      return `<a href="${esc(href)}">${esc(v)}</a>`;
    })
    .join(" &middot; ");

  const sections = normalizeFactsToSections(facts)
    .filter((s) => s.entries.length > 0)
    .map((s) => {
      const entries = s.entries
        .map(
          (e) => `<div class="entry"><div class="row"><strong>${esc(e.left)}</strong>${e.right ? `<span>${esc(e.right)}</span>` : ""}</div>${e.sub ? `<div class="sub">${esc(e.sub)}</div>` : ""}${e.bullets?.length ? `<ul>${e.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}</div>`
        )
        .join("");
      return `<h2>${esc(s.heading)}</h2>${entries}`;
    })
    .join("");

  const skills = renderSkills(facts);

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(name)} - CV</title>
<style>
@page { size: A4; margin: 14mm 16mm; }
body { font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 10.5pt; color: #111; line-height: 1.42; margin: 0; }
h1 { font-size: 19pt; margin: 0 0 2pt; letter-spacing: 0.5pt; text-transform: uppercase; }
.contact { font-size: 9pt; margin-bottom: 10pt; }
.contact a { color: #111; text-decoration: none; }
h2 { font-size: 11.5pt; text-transform: uppercase; letter-spacing: 1pt; border-bottom: 1.2pt solid #111; padding-bottom: 2pt; margin: 12pt 0 6pt; }
p { margin: 3pt 0; }
.entry { margin-bottom: 7pt; page-break-inside: avoid; }
.row { display: flex; justify-content: space-between; gap: 12pt; }
.sub { color: #444; font-style: italic; font-size: 9.5pt; }
ul { margin: 3pt 0 0 0; padding-left: 14pt; }
li { margin: 1.5pt 0; }
.targeted { font-size: 8.5pt; color: #666; margin-top: 14pt; border-top: 0.5pt solid #ccc; padding-top: 4pt; }
</style></head>
<body>
<h1>${esc(name)}</h1>
${contactLine ? `<div class="contact">${contactLine}</div>` : ""}

<h2>Summary</h2>
<p>${esc(summary)}</p>
${sections}
${skills ? `<h2>Technical Skills</h2>${skills}` : ""}

<p class="targeted">Tailored for: ${esc(job.title)} &mdash; ${esc(job.company)}. DRAFT: review every line before sending.</p>
</body></html>`;
}

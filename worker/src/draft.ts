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
export async function tailorSummary(
  ai: AiLike,
  facts: CvFacts,
  job: DraftContext
): Promise<{ summary: string; unsupported: boolean }> {
  const allowedFacts = JSON.stringify({
    summary_signal: facts.summary_signal,
    skills: facts.skills,
    projects: facts.projects,
    education: facts.education,
    level: facts.level,
  });
  const res = await ai.run(MODEL, {
    messages: [
      {
        role: "system",
        content:
          "You tailor a CV summary for one job. Use ONLY the facts given. Never invent employers, metrics, tools, or experience. If a claim would need information not in the facts, write [UNSUPPORTED] instead of inventing. Output 3-4 sentences, no preamble, no markdown.",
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
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Single-column, ATS-parseable, print-CSS (DESIGN.md §6). Chromium renders
// this to PDF on demand later; no storage of PDFs.
export function renderCvHtml(facts: CvFacts, job: DraftContext, summary: string): string {
  const contact = [
    facts.contact.email,
    facts.contact.phone,
    facts.contact.linkedin,
    facts.contact.github,
    facts.contact.portfolio,
  ]
    .filter(Boolean)
    .map((c) => `<a href="${esc(c.includes("@") ? "mailto:" + c : c.startsWith("http") ? c : "https://" + c)}">${esc(c)}</a>`)
    .join(" &middot; ");

  const skills = Object.entries(facts.skills)
    .map(
      ([group, items]) =>
        `<p><strong>${esc(group.replace(/_/g, " "))}:</strong> ${esc(items.join(", "))}</p>`
    )
    .join("");

  const education = facts.education
    .map(
      (e) => `<div class="entry"><div class="row"><strong>${esc(e.degree)}</strong><span>${esc(e.dates)}</span></div><div class="row sub">${esc(e.school)}${e.location ? " &middot; " + esc(e.location) : ""}</div></div>`
    )
    .join("");

  const projects = facts.projects
    .map(
      (p) => `<div class="entry"><div class="row"><strong>${esc(p.name)}</strong><span>${esc(p.stack.join(", "))}</span></div><ul>${p.bullets
        .map((b) => `<li>${esc(b)}</li>`)
        .join("")}</ul></div>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(facts.name)} - CV</title>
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
<h1>${esc(facts.name)}</h1>
<div class="contact">${contact} &middot; ${esc(facts.location.city)}</div>

<h2>Summary</h2>
<p>${esc(summary)}</p>

<h2>Education</h2>
${education}

<h2>Projects</h2>
${projects}

<h2>Technical Skills</h2>
${skills}

<p class="targeted">Tailored for: ${esc(job.title)} &mdash; ${esc(job.company)}. DRAFT: review every line before sending.</p>
</body></html>`;
}

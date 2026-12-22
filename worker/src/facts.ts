import type { CvDoc } from "./cv/doc.js";
import { docToFacts, factsToDoc, sanitizeDoc } from "./cv/doc.js";
import { extractPdfLayoutText } from "./cv/pdftext.js";
import { applyPlacements, findMissingLines, parsePlacements, PLACE_SYSTEM, placementPrompt } from "./cv/completeness.js";

// The ONLY reader of personal facts (DESIGN.md §6). Facts live in the D1
// `facts` table, never in the (public) repo, and reach nothing public.
export interface CvFacts {
  name: string;
  contact: Record<string, string>;
  location: { city: string; country: string; basis?: string };
  education: { degree: string; school: string; location?: string; dates: string }[];
  skills: Record<string, string[]>;
  summary_signal?: string;
  projects: { name: string; stack: string[]; bullets: string[] }[];
  level?: Record<string, unknown>;
  [key: string]: unknown;
}


export async function loadFacts(db: D1Database, profileId: number): Promise<Record<string, unknown> | null> {
  const row = await db
    .prepare("SELECT facts_json FROM facts WHERE profile_id = ?")
    .bind(profileId)
    .first<{ facts_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.facts_json) as CvFacts;
  } catch {
    return null;
  }
}

export async function saveFacts(db: D1Database, profileId: number, facts: Record<string, unknown>): Promise<void> {
  await db
    .prepare(
      `INSERT INTO facts (profile_id, facts_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET facts_json = excluded.facts_json, updated_at = excluded.updated_at`
    )
    .bind(profileId, JSON.stringify(facts), Math.floor(Date.now() / 1000))
    .run();
}

/** What the parser could not place (shown in the CV editor for review). */
export interface ParseReport {
  lines: number; // meaningful source lines checked
  repaired: number; // lines restored verbatim by the placement pass
  unplaced: string[]; // lines still missing from the structured CV
}

export interface CvRecord {
  facts: Record<string, unknown>;
  doc: CvDoc;
  report: ParseReport | null;
  updatedAt: number;
}

/**
 * The stored CV: the structured document (parsed once, then edited) plus the
 * facts every other module reads. Rows from before the document existed get
 * their document projected from the facts on read.
 */
export async function loadCv(db: D1Database, profileId: number): Promise<CvRecord | null> {
  const row = await db
    .prepare("SELECT facts_json, doc_json, parse_report, updated_at FROM facts WHERE profile_id = ?")
    .bind(profileId)
    .first<{ facts_json: string; doc_json: string | null; parse_report: string | null; updated_at: number }>();
  if (!row) return null;
  let facts: Record<string, unknown>;
  try {
    facts = JSON.parse(row.facts_json) as Record<string, unknown>;
  } catch {
    return null;
  }
  let doc: CvDoc | null = null;
  if (row.doc_json) {
    try {
      doc = sanitizeDoc(JSON.parse(row.doc_json));
    } catch {
      doc = null;
    }
  }
  let report: ParseReport | null = null;
  if (row.parse_report) {
    try {
      report = JSON.parse(row.parse_report) as ParseReport;
    } catch {
      report = null;
    }
  }
  return { facts, doc: doc ?? factsToDoc(facts), report, updatedAt: row.updated_at };
}

/**
 * Saves the CV document and keeps the facts in step with it. `source` and
 * `report` are only given on a fresh upload (the one and only parse).
 */
export async function saveCv(
  db: D1Database,
  profileId: number,
  doc: CvDoc,
  opts: { prevFacts?: Record<string, unknown> | null; facts?: Record<string, unknown>; source?: string; report?: ParseReport | null } = {}
): Promise<Record<string, unknown>> {
  const facts = opts.facts ?? docToFacts(doc, opts.prevFacts ?? null);
  const now = Math.floor(Date.now() / 1000);
  if (opts.source !== undefined) {
    await db
      .prepare(
        `INSERT INTO facts (profile_id, facts_json, doc_json, source_text, parse_report, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(profile_id) DO UPDATE SET facts_json = excluded.facts_json, doc_json = excluded.doc_json,
           source_text = excluded.source_text, parse_report = excluded.parse_report, updated_at = excluded.updated_at`
      )
      .bind(profileId, JSON.stringify(facts), JSON.stringify(doc), opts.source.slice(0, 60000), opts.report ? JSON.stringify(opts.report) : null, now)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO facts (profile_id, facts_json, doc_json, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(profile_id) DO UPDATE SET facts_json = excluded.facts_json, doc_json = excluded.doc_json, updated_at = excluded.updated_at`
      )
      .bind(profileId, JSON.stringify(facts), JSON.stringify(doc), now)
      .run();
  }
  return facts;
}

/** The original CV text as uploaded (honesty corpus for AI edits). */
export async function loadCvSource(db: D1Database, profileId: number): Promise<string> {
  const row = await db
    .prepare("SELECT source_text FROM facts WHERE profile_id = ?")
    .bind(profileId)
    .first<{ source_text: string | null }>();
  return row?.source_text ?? "";
}

interface AiLike {
  run(model: string, inputs: Record<string, unknown>): Promise<{
    response?: string;
    choices?: { message?: { content?: string } }[];
  }>;
}

const EXTRACT_MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

const EXTRACT_SYSTEM = `You convert a CV/resume into STRICT JSON only, no prose, no markdown fences.
Shape:
{"name":"","contact":{"email":"","phone":"","links":[]},"location":{"city":"","country":""},"summary_signal":"","section_order":[],"headings":{},"education":[{"school":"","location":"","degree":"","dates":"","bullets":[]}],"experience":[{"role":"","company":"","location":"","dates":"","stack":[],"bullets":[]}],"projects":[{"name":"","stack":[],"dates":"","location":"","bullets":[]}],"skills":{"<group as printed>":[]},"extra_sections":[{"heading":"","entries":[{"title":"","subtitle":"","dates":"","location":"","bullets":[]}],"lines":[]}]}
Rules:
- Use ONLY information present in the CV text. Never invent employers, dates, tools or metrics.
- NOTHING may be dropped: every line of the CV must land somewhere in the JSON.
- Lines starting with "• " are bullets. A tab separates a left column from a right-aligned column (dates or locations).
- contact.links: every URL/handle (LinkedIn, GitHub, portfolio) as printed; full URLs given in parentheses win.
- summary_signal: the CV's own summary/profile paragraph, verbatim (empty string if none).
- section_order: the CV's sections in printed order, using "education","experience","projects","skills" for those and the printed heading for anything else.
- headings: printed heading for each of education/experience/projects/skills when it differs from those words (e.g. {"experience":"Work History"}).
- skills: keep the CV's own group names and items exactly (e.g. "Developer Tools"); use one group "Skills" if the CV has no groups.
- experience.location: the city/country of that role as printed. experience.stack: ONLY technologies named for THAT role.
- extra_sections: every other section (certifications, awards, languages, publications, volunteering, interests…). Structured items go in entries; one-line items go in lines, verbatim.
- bullets: copy EVERY bullet line for each entry verbatim, one per array element (typically 3-12 per role). Keep numbers, metrics and named systems intact. Do not merge, drop, shorten or summarize.`;

/** Layout-aware text from an uploaded PDF CV (see cv/pdftext.ts). */
export async function extractPdfCvText(data: ArrayBuffer): Promise<string> {
  return await extractPdfLayoutText(data);
}

/**
 * Candidates for the JSON object in a model reply: every balanced {...} span
 * (string/escape aware), in document order. Tolerates markdown fences,
 * prose before/after the JSON, and several objects in one reply.
 */
export function jsonCandidates(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          out.push(text.slice(i, j + 1));
          i = j;
          break;
        }
      }
    }
  }
  return out;
}

function parseFactsObject(raw: string): Record<string, unknown> | null {
  for (const candidate of jsonCandidates(raw)) {
    // Models occasionally emit trailing commas inside objects/arrays.
    for (const attempt of [candidate, candidate.replace(/,\s*([}\]])/g, "$1")]) {
      try {
        const parsed = JSON.parse(attempt) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
        if (typeof parsed.name !== "string") continue;
        return parsed;
      } catch {
        /* try the next variant/candidate */
      }
    }
  }
  return null;
}

/** Lines that start (after optional whitespace) with a bullet glyph. */
const BULLET_CHARS = ["•", "-", "*", "–", "·", "▪"];

export function countCvBulletLines(cvText: string): number {
  let n = 0;
  for (const line of cvText.split(/\r?\n/)) {
    const t = line.trimStart();
    if (t && BULLET_CHARS.includes(t[0])) n += 1;
  }
  return n;
}

const replyText = (r: { response?: string; choices?: { message?: { content?: string } }[] }) =>
  r.response ?? r.choices?.[0]?.message?.content ?? "";

/** One extraction call: CV text -> facts JSON (null when nothing parses). */
export async function extractCvFacts(
  ai: AiLike,
  cvText: string,
  rawOut?: { raw?: string }
): Promise<Record<string, unknown> | null> {
  const res = await ai.run(EXTRACT_MODEL, {
    messages: [
      { role: "system", content: EXTRACT_SYSTEM },
      { role: "user", content: cvText.slice(0, 20000) },
    ],
    // Workers AI's default max_tokens is far too small for a full CV JSON:
    // the reply gets cut mid-object and nothing parses.
    max_tokens: 8192,
  });
  const text = replyText(res);
  if (rawOut) rawOut.raw = text;
  return parseFactsObject(text);
}

/**
 * The one-time parse of an uploaded CV: extraction, then the completeness
 * check against the source text. Missing lines are placed back verbatim by a
 * small placement call (outline + missing lines only, never the whole CV);
 * whatever is still missing is reported, never silently dropped.
 */
export async function parseCv(
  ai: AiLike,
  cvText: string,
  rawOut?: { raw?: string }
): Promise<{ facts: Record<string, unknown>; report: ParseReport } | null> {
  const facts = await extractCvFacts(ai, cvText, rawOut);
  if (!facts) return null;
  const first = findMissingLines(cvText, facts);
  let unplaced = first.missing;
  if (unplaced.length) {
    const batch = unplaced.slice(0, 60);
    try {
      const res = await ai.run(EXTRACT_MODEL, {
        messages: [
          { role: "system", content: PLACE_SYSTEM },
          { role: "user", content: placementPrompt(facts, batch, cvText) },
        ],
        max_tokens: 1200,
      });
      const left = applyPlacements(facts, batch, parsePlacements(replyText(res)), cvText);
      unplaced = [...left, ...unplaced.slice(60)];
    } catch {
      /* placement is best effort; the report still lists the lines */
    }
  }
  return {
    facts,
    report: { lines: first.checked, repaired: first.missing.length - unplaced.length, unplaced },
  };
}

/** Flattened skill keywords for the UI preview (parse/dedupe). */
export function factKeywords(facts: Record<string, unknown>): string[] {
  const skills = facts.skills as Record<string, string[]> | string[] | undefined;
  const seen = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v !== "string") return;
    const t = v.trim();
    if (t && !seen.has(t.toLowerCase())) seen.add(t.toLowerCase());
  };
  if (Array.isArray(skills)) skills.forEach(add);
  else if (skills && typeof skills === "object") {
    for (const items of Object.values(skills)) if (Array.isArray(items)) items.forEach(add);
  }
  return [...seen];
}

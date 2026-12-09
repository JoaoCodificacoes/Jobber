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

interface AiLike {
  run(model: string, inputs: Record<string, unknown>): Promise<{
    response?: string;
    choices?: { message?: { content?: string } }[];
  }>;
}

const EXTRACT_MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

const EXTRACT_SYSTEM = `You convert a CV/resume into STRICT JSON only, no prose, no markdown fences.
Shape:
{"name":"","contact":{"email":"","phone":"","links":[]},"location":{"city":"","country":""},"summary_signal":"","education":[{"degree":"","school":"","dates":""}],"experience":[{"role":"","company":"","dates":"","stack":[],"bullets":[]}],"projects":[{"name":"","stack":[],"bullets":[]}],"skills":{"Languages":[],"Frameworks":[],"Tools":[],"Other":[]}}
Rules:
- Use ONLY information present in the CV text. Never invent employers, dates, tools or metrics.
- Omit empty fields as empty strings/arrays; keep the keys.
- skills: group the CV's keywords/technologies into the four groups (rename groups only if clearly better).
- bullets: copy EVERY bullet/initiative line the CV has for each role and project (typically 3-12 per role); keep numbers, metrics and named systems intact. Do not merge, drop, or summarize bullets — they are the substance later drafts are written from.`;

const PDF_MAX_BYTES = 4_000_000;

export async function extractPdfCvText(data: ArrayBuffer): Promise<string> {
  if (data.byteLength === 0) throw new Error("empty PDF");
  if (data.byteLength > PDF_MAX_BYTES) throw new Error("PDF too large (max 4 MB)");
  const { extractText } = await import("unpdf");
  const { text } = await extractText(new Uint8Array(data), { mergePages: true });
  return String(text ?? "");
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
  const text = res.response ?? res.choices?.[0]?.message?.content ?? "";
  if (rawOut) rawOut.raw = text;
  return parseFactsObject(text);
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

// AI help inside the CV editor. The user picks a scope (whole CV, or one
// section) and writes an instruction; the model returns edited text for that
// scope only. The server merges it into a PROPOSAL and validates every change
// against the user's own CV — nothing is saved until the user accepts it in
// the editor, and the user can always edit any line by hand.
//
// Honesty rules (enforced in code, not just prompted):
//   - no number/metric that does not appear in the user's CV
//   - no tech-shaped term (PostgreSQL, C#, Node.js, AWS…) the CV never mentions
//   - skills may be reordered or removed, never added
//   - structure (titles, companies, dates, ids) is copied, never model-written

import type { CvDoc, CvSection } from "./doc.js";
import { docText } from "./doc.js";

export interface AssistChange {
  sectionId: string;
  entryId?: string;
  field: "text" | "bullets" | "lines" | "skills";
  label: string;
  before: string[];
  after: string[];
}

export interface AssistResult {
  doc: CvDoc;
  changes: AssistChange[];
  rejected: string[];
  note: string;
}

export const ASSIST_SYSTEM = `You edit part of a CV following the user's instruction. You get the CV part as JSON (and sometimes the target job).
Return STRICT JSON only, no prose, no fences: {"sections":[...],"note":"one short sentence saying what you changed"}.
Return only the sections you changed, each with its "id". Per kind, return only:
- summary: {"id","text"}
- experience/projects/education/other: {"id","entries":[{"id","bullets":[...]}],"lines":[...]} (only the entries you changed)
- skills: {"id","groups":[{"group","items":[...]}]}
Rules:
- Use ONLY facts already in the CV. Never add numbers, metrics, employers, tools or skills that are not in it.
- You may rephrase, tighten, reorder, merge or remove bullets; reorder or remove skills (never add one).
- Bullets: one line each, strong past-tense achievements, no first person, keep every number you keep exactly as written.
- Never change titles, companies, schools, dates or ids.`;

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x) => (x as string).trim()).filter(Boolean) : null;

/** The scoped CV part the model sees (text only; no hidden metadata). */
export function scopeJson(doc: CvDoc, scope: string | null): string {
  const sections = doc.sections
    .filter((s) => !scope || s.id === scope)
    .map((s) => {
      if (s.kind === "summary") return { id: s.id, kind: s.kind, text: s.text ?? "" };
      if (s.kind === "skills") return { id: s.id, kind: s.kind, groups: s.groups ?? [] };
      return {
        id: s.id,
        kind: s.kind,
        heading: s.heading,
        entries: (s.entries ?? []).map((e) => ({
          id: e.id,
          title: [e.title, e.titleNote].filter(Boolean).join(" | "),
          ...(e.sub ? { sub: e.sub } : {}),
          bullets: e.bullets,
        })),
        ...(s.lines?.length ? { lines: s.lines } : {}),
      };
    });
  return JSON.stringify({ sections });
}

export function assistPrompt(
  doc: CvDoc,
  scope: string | null,
  instruction: string,
  job?: { title: string; company: string; brief?: string }
): { system: string; user: string } {
  return {
    system: ASSIST_SYSTEM,
    user: `${job ? `Target job: ${job.title} at ${job.company}${job.brief ? `\n${job.brief}` : ""}\n\n` : ""}CV part:\n${scopeJson(doc, scope)}\n\nInstruction: ${instruction}`,
  };
}

// ---------------------------------------------------------------------------
// honesty checks
// ---------------------------------------------------------------------------

function norm(s: string): string {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Numbers as written, normalized (1,200 -> 1200; 31% -> 31). */
function numbersIn(s: string): string[] {
  return (s.match(/\d[\d.,]*/g) ?? []).map((n) => n.replace(/[.,]$/, "").replace(/,(?=\d{3}\b)/g, ""));
}

/** Tech-shaped tokens: internal capitals, digits, or symbols (C#, Node.js, K8s, AWS). */
function techTerms(s: string): string[] {
  return (s.match(/[A-Za-z][\w.+#/-]*[\w+#]/g) ?? []).filter(
    (t) => /[A-Z].*[A-Z]/.test(t) || /[a-z][A-Z]/.test(t) || /[#+]/.test(t) || /[A-Za-z]\.[A-Za-z]/.test(t) || (/\d/.test(t) && /[A-Za-z]/.test(t))
  );
}

/** Capitalised words that do not start a sentence: likely names (Lambda, Stripe). */
function properNouns(s: string): string[] {
  const out: string[] = [];
  const re = /(^|[.!?;:]\s+|[\s(/,"'“-]+)([A-Z][\w'’-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const sentenceStart = m.index === 0 || /[.!?;:]\s+$/.test(m[1]) || m[1] === "";
    if (!sentenceStart) out.push(m[2]);
  }
  return out;
}

export interface HonestyCorpus {
  text: string; // normalized
  numbers: Set<string>;
}

export function honestyCorpus(doc: CvDoc, extra: string[] = []): HonestyCorpus {
  const raw = [docText(doc), ...extra].join("\n");
  return { text: norm(raw), numbers: new Set(numbersIn(raw)) };
}

/** Why `text` is not supported by the corpus, or null when it is. */
export function unsupportedReason(text: string, corpus: HonestyCorpus): string | null {
  const newNumber = numbersIn(text).find((n) => !corpus.numbers.has(n));
  if (newNumber) return `adds the number "${newNumber}", which is not in your CV`;
  const newTerm = [...techTerms(text), ...properNouns(text)].find((t) => !corpus.text.includes(norm(t)));
  if (newTerm) return `mentions "${newTerm}", which is not in your CV`;
  return null;
}

// ---------------------------------------------------------------------------
// merge
// ---------------------------------------------------------------------------

function parseReply(text: string): { sections: Record<string, unknown>[]; note: string } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  for (const candidate of [text.slice(start, end + 1), text.slice(start, end + 1).replace(/,\s*([}\]])/g, "$1")]) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const sections = Array.isArray(parsed.sections) ? parsed.sections.filter(isObj) : [];
      return { sections, note: typeof parsed.note === "string" ? parsed.note.slice(0, 300) : "" };
    } catch {
      /* next */
    }
  }
  return null;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Merges the model reply into a copy of `doc` (only inside `scope`) and
 * validates each change. Returns the proposal plus what was rejected and why.
 */
export function mergeAssist(doc: CvDoc, scope: string | null, reply: string, corpus: HonestyCorpus): AssistResult {
  const out: CvDoc = JSON.parse(JSON.stringify(doc)) as CvDoc;
  const changes: AssistChange[] = [];
  const rejected: string[] = [];
  const parsed = parseReply(reply);
  if (!parsed) return { doc: out, changes, rejected: ["The AI reply could not be read — try rephrasing the instruction."], note: "" };

  for (const r of parsed.sections) {
    const id = typeof r.id === "string" ? r.id : "";
    if (scope && id !== scope) continue;
    const sec: CvSection | undefined = out.sections.find((s) => s.id === id);
    if (!sec) continue;
    const label = sec.heading || sec.kind;

    if (sec.kind === "summary" && typeof r.text === "string") {
      const after = r.text.replace(/\[UNSUPPORTED\]/gi, "").replace(/\s{2,}/g, " ").trim();
      if (!after || after === (sec.text ?? "")) continue;
      const why = unsupportedReason(after, corpus);
      if (why) rejected.push(`${label}: ${why}`);
      else {
        changes.push({ sectionId: sec.id, field: "text", label, before: [sec.text ?? ""], after: [after] });
        sec.text = after;
      }
      continue;
    }

    if (sec.kind === "skills" && Array.isArray(r.groups)) {
      const known = new Set((sec.groups ?? []).flatMap((g) => g.items.map((i) => i.toLowerCase())));
      for (const g of r.groups.filter(isObj)) {
        const target = (sec.groups ?? []).find((x) => x.group.toLowerCase() === String(g.group ?? "").toLowerCase());
        const items = strings(g.items);
        if (!target || !items) continue;
        const added = items.filter((i) => !known.has(i.toLowerCase()));
        if (added.length) rejected.push(`${label} › ${target.group}: cannot add ${added.slice(0, 3).map((a) => `"${a}"`).join(", ")} (not in your CV)`);
        const byLower = new Map(target.items.map((i) => [i.toLowerCase(), i]));
        const kept = [...new Set(items.map((i) => i.toLowerCase()))].filter((i) => byLower.has(i)).map((i) => byLower.get(i)!);
        if (!same(kept, target.items) && kept.length) {
          changes.push({ sectionId: sec.id, field: "skills", label: `${label} › ${target.group}`, before: target.items, after: kept });
          target.items = kept;
        }
      }
      continue;
    }

    if (Array.isArray(r.entries)) {
      for (const re of r.entries.filter(isObj)) {
        const entry = (sec.entries ?? []).find((e) => e.id === re.id);
        const bullets = strings(re.bullets);
        if (!entry || !bullets) continue;
        const cleaned = bullets.map((b) => b.replace(/^[•\-*–]\s*/, "").replace(/\[UNSUPPORTED\]/gi, "").trim()).filter(Boolean);
        if (same(cleaned, entry.bullets)) continue;
        const bad = cleaned.map((b) => unsupportedReason(b, corpus)).find(Boolean);
        const where = `${label} › ${entry.title || entry.sub || "entry"}`;
        if (bad) {
          rejected.push(`${where}: ${bad}`);
          continue;
        }
        changes.push({ sectionId: sec.id, entryId: entry.id, field: "bullets", label: where, before: entry.bullets, after: cleaned });
        entry.bullets = cleaned;
      }
    }
    const lines = strings(r.lines);
    if (lines && sec.kind === "other" && !same(lines, sec.lines ?? [])) {
      const bad = lines.map((l) => unsupportedReason(l, corpus)).find(Boolean);
      if (bad) rejected.push(`${label}: ${bad}`);
      else {
        changes.push({ sectionId: sec.id, field: "lines", label, before: sec.lines ?? [], after: lines });
        sec.lines = lines;
      }
    }
  }
  return { doc: out, changes, rejected, note: parsed.note };
}

// Parse completeness (the "CV gets nerfed at parse" fix). After the one AI
// extraction, every meaningful line of the source text is checked against
// the structured facts. Lines that did not make it are placed back VERBATIM
// by a tiny placement call (the model only picks where a line goes; it never
// rewrites it), and whatever is still missing is reported to the user.

const BULLET_RE = /^\s*[•∙·▪◦‣●○■□\-*–]\s+/;

function norm(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%+#.]+/gu, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(s: string): string[] {
  return norm(s).split(" ").filter((t) => t.length >= 2 || /\d/.test(t));
}

const isNumber = (t: string) => /\d/.test(t);

function collectStrings(v: unknown, out: string[]): void {
  if (typeof v === "string") out.push(v);
  else if (typeof v === "number") out.push(String(v));
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.push(k); // skill group names live in keys
      collectStrings(x, out);
    }
  }
}

export interface Corpus {
  text: string;
  tokens: Set<string>;
}

export function corpusOf(facts: Record<string, unknown>): Corpus {
  const parts: string[] = [];
  collectStrings(facts, parts);
  const text = ` ${parts.map(norm).join(" | ")} `;
  return { text, tokens: new Set(tokens(parts.join(" "))) };
}

/** Meaningful source lines: trimmed, de-duplicated, page furniture skipped. */
export function sourceLines(cvText: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of cvText.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "").trim();
    if (!line) continue;
    if (/^(page\s*)?\d+(\s*(\/|of)\s*\d+)?$/i.test(line)) continue;
    const key = norm(line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out;
}

/** Is this source line represented in the facts? */
export function lineCovered(line: string, corpus: Corpus): boolean {
  const bullet = BULLET_RE.test(line);
  const body = line.replace(BULLET_RE, "");
  const n = norm(body);
  if (!n) return true;
  if (corpus.text.includes(` ${n} `) || (n.length >= 12 && corpus.text.includes(n))) return true;
  const toks = [...new Set(tokens(body))];
  if (toks.length < 2) return true; // too short to judge (a lone date / glyph)
  // Section headings ("Technical Skills") are structure, not content.
  if (!bullet && toks.length <= 3 && !toks.some(isNumber) && !body.includes("\t") && !/[,:;]/.test(body)) return true;
  const hit = toks.filter((t) => corpus.tokens.has(t)).length / toks.length;
  const numbersKept = toks.filter(isNumber).every((t) => corpus.tokens.has(t));
  if (bullet || toks.length >= 8) return hit >= 0.85 && numbersKept;
  return hit >= 0.6;
}

export function findMissingLines(cvText: string, facts: Record<string, unknown>): { checked: number; missing: string[] } {
  const corpus = corpusOf(facts);
  const lines = sourceLines(cvText);
  return { checked: lines.length, missing: lines.filter((l) => !lineCovered(l, corpus)) };
}

// ---------------------------------------------------------------------------
// placement
// ---------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Compact outline of where a line can go: "experience:0 = Role @ Company". */
export function outlineOf(facts: Record<string, unknown>): string[] {
  const out: string[] = [];
  const label = (k: string, e: Record<string, unknown>) =>
    k === "experience"
      ? `${str(e.role)}${str(e.company) ? ` @ ${str(e.company)}` : ""}`
      : k === "education"
        ? `${str(e.degree)}${str(e.school) ? ` @ ${str(e.school)}` : ""}`
        : str(e.name);
  for (const k of ["experience", "education", "projects"]) {
    const arr = facts[k];
    if (Array.isArray(arr)) arr.forEach((e, i) => isObj(e) && out.push(`${k}:${i} = ${label(k, e).slice(0, 80)}`));
  }
  const extra = facts.extra_sections;
  if (Array.isArray(extra)) extra.forEach((s) => isObj(s) && str(s.heading) && out.push(`extra:${str(s.heading)}`));
  if (isObj(facts.skills)) for (const g of Object.keys(facts.skills)) out.push(`skills:${g}`);
  out.push("summary", "contact");
  return out;
}

export const PLACE_SYSTEM = `Some lines of a CV were left out of its structured JSON. For each numbered line, choose where it belongs, using ONLY a target from the outline, or "new:<Section heading>" for a section the outline lacks, or "skip" for page furniture (page numbers, "References available on request").
Return STRICT JSON only: {"placements":[{"line":1,"target":"experience:0"}]}`;

export function placementPrompt(facts: Record<string, unknown>, missing: string[], cvText: string): string {
  const lines = sourceLines(cvText);
  const ctx = (l: string) => {
    const i = lines.indexOf(l);
    return i > 0 ? `   (comes after: ${lines[i - 1].slice(0, 80)})` : "";
  };
  return `Outline:\n${outlineOf(facts).join("\n")}\n\nMissing lines:\n${missing
    .map((l, i) => `${i + 1}. ${l.slice(0, 400)}${ctx(l)}`)
    .join("\n")}`;
}

export function parsePlacements(text: string): { line: number; target: string }[] {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const parsed = JSON.parse(m[0]) as { placements?: unknown };
    if (!Array.isArray(parsed.placements)) return [];
    return parsed.placements
      .filter(isObj)
      .map((p) => ({ line: Number(p.line), target: str(p.target) }))
      .filter((p) => Number.isInteger(p.line) && p.target);
  } catch {
    return [];
  }
}

function cleanLine(l: string): string {
  return l.replace(BULLET_RE, "").replace(/\t+/g, " — ").trim();
}

/**
 * Applies placements, copying each line verbatim into the chosen spot.
 * Returns the lines that could not be placed.
 */
const KIND_HEADINGS: Record<string, string[]> = {
  education: ["education"],
  experience: ["experience", "work experience", "professional experience", "employment", "work history"],
  projects: ["projects", "personal projects", "selected projects"],
  skills: ["technical skills", "skills", "core skills"],
};

/** Where a new section belongs in section_order: by its position in the source. */
function insertAt(order: string[], facts: Record<string, unknown>, line: string, sourceText: string): number {
  const lines = sourceLines(sourceText).map(norm);
  const at = lines.indexOf(norm(line));
  if (at < 0) return order.length;
  const headings = isObj(facts.headings) ? facts.headings : {};
  for (let i = 0; i < order.length; i++) {
    const k = order[i];
    const names = [str(headings[k]), ...(KIND_HEADINGS[k] ?? [k])].filter(Boolean).map(norm);
    const pos = lines.findIndex((l) => names.includes(l));
    if (pos > at) return i;
  }
  return order.length;
}

export function applyPlacements(
  facts: Record<string, unknown>,
  missing: string[],
  placements: { line: number; target: string }[],
  sourceText = ""
): string[] {
  const placed = new Set<number>();
  const extras = (facts.extra_sections = Array.isArray(facts.extra_sections) ? facts.extra_sections : []) as Record<string, unknown>[];
  const order = (facts.section_order = Array.isArray(facts.section_order) ? facts.section_order : []) as string[];
  const findExtra = (h: string) => extras.find((s) => isObj(s) && str(s.heading).toLowerCase() === h.toLowerCase());
  for (const p of placements) {
    const idx = p.line - 1;
    const line = missing[idx];
    if (line === undefined || placed.has(idx)) continue;
    const text = cleanLine(line);
    const [kind, ...restParts] = p.target.split(":");
    const rest = restParts.join(":").trim();
    let ok = false;
    if (["experience", "education", "projects"].includes(kind)) {
      const arr = facts[kind];
      const e = Array.isArray(arr) ? arr[Number(rest.split(" ")[0])] : undefined;
      if (isObj(e)) {
        const bullets = Array.isArray(e.bullets) ? (e.bullets as unknown[]) : [];
        bullets.push(text);
        e.bullets = bullets;
        ok = true;
      }
    } else if (kind === "extra" || kind === "new") {
      const heading = rest.replace(/\s*=.*$/, "");
      if (heading) {
        let s = findExtra(heading);
        if (!s) {
          s = { heading, entries: [], lines: [] };
          extras.push(s);
          if (order.length) order.splice(insertAt(order, facts, line, sourceText), 0, heading);
        }
        if (norm(text) !== norm(heading)) {
          const ls = Array.isArray(s.lines) ? (s.lines as unknown[]) : [];
          ls.push(text);
          s.lines = ls;
        }
        ok = true;
      }
    } else if (kind === "skills" && isObj(facts.skills)) {
      const group = rest || "Skills";
      const skills = facts.skills as Record<string, unknown>;
      const items = Array.isArray(skills[group]) ? (skills[group] as unknown[]).map(String) : [];
      const list = (text.includes(":") ? text.slice(text.indexOf(":") + 1) : text).split(/\s*[,;]\s*/).map((s) => s.trim()).filter(Boolean);
      for (const it of list) if (!items.some((x) => x.toLowerCase() === it.toLowerCase())) items.push(it);
      skills[group] = items;
      ok = true;
    } else if (kind === "summary") {
      facts.summary_signal = [str(facts.summary_signal), text].filter(Boolean).join(" ");
      ok = true;
    } else if (kind === "contact") {
      const c = (isObj(facts.contact) ? facts.contact : (facts.contact = {})) as Record<string, unknown>;
      const links = Array.isArray(c.links) ? (c.links as unknown[]) : [];
      links.push(text);
      c.links = links;
      ok = true;
    } else if (kind === "skip") {
      ok = tokens(text).length <= 4; // never let "skip" swallow real content
    }
    if (ok) placed.add(idx);
  }
  return missing.filter((_, i) => !placed.has(i));
}

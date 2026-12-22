// The CV document: ONE structured JSON shape that is parsed once from the
// uploaded CV, stored, edited in the app and rendered to PDF. Shared verbatim
// by the worker (PDF + AI) and the UI (live A4 page), so what you see in the
// app is what the PDF prints. Pure TypeScript: no DOM, no Workers APIs.
//
// Layout = Jake's Resume (github.com/jakegut/resume): centered small-caps name,
// `|`-separated contact line, small-caps section titles over a full rule,
// two-line subheadings (bold title / right-aligned date, italic sub / italic
// right), one-line project headings ("Name | stack"), tiny-bullet items and a
// bold-label skills block.

export type CvSectionKind = "summary" | "education" | "experience" | "projects" | "skills" | "other";

export interface CvEntry {
  id: string;
  title: string; // bold left (role / school / project / item)
  titleNote?: string; // italic after " | " on the title line (project stack)
  right?: string; // right of the title line (dates, or location for education)
  sub?: string; // italic second line, left (company / degree)
  subRight?: string; // italic second line, right (location / dates)
  bullets: string[];
  stack?: string[]; // not printed for experience; kept so facts round-trip
}

export interface CvSkillGroup {
  group: string;
  items: string[];
}

export interface CvSection {
  id: string;
  kind: CvSectionKind;
  heading: string;
  text?: string; // summary
  entries?: CvEntry[]; // education / experience / projects / other
  lines?: string[]; // other: plain lines (certifications, languages, awards…)
  groups?: CvSkillGroup[]; // skills
}

export interface CvDoc {
  version: 1;
  name: string;
  contact: string[];
  sections: CvSection[];
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(str).filter(Boolean) : typeof v === "string" && v.trim() ? [v.trim()] : [];
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

let idCounter = 0;
/** Short unique id for sections/entries (stable once stored). */
export function newId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36).slice(-4)}${idCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

const DEFAULT_HEADINGS: Record<Exclude<CvSectionKind, "other">, string> = {
  summary: "Summary",
  education: "Education",
  experience: "Experience",
  projects: "Projects",
  skills: "Technical Skills",
};

// ---------------------------------------------------------------------------
// facts -> doc
// ---------------------------------------------------------------------------

function contactList(facts: Record<string, unknown>): string[] {
  const c = facts.contact;
  const out: string[] = [];
  const push = (v: string) => {
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  if (Array.isArray(c)) c.forEach((v) => push(str(v)));
  else if (isObj(c)) {
    for (const [k, v] of Object.entries(c)) {
      if (k === "links") strList(v).forEach(push);
      else if (Array.isArray(v)) strList(v).forEach(push);
      else push(str(v));
    }
  }
  return out;
}

function entryFrom(kind: CvSectionKind, e: Record<string, unknown>, i: number): CvEntry {
  const bullets = strList(e.bullets);
  const stack = strList(e.stack);
  const id = str(e.id) || `${kind.slice(0, 3)}${i}`;
  if (kind === "education") {
    return {
      id,
      title: str(e.school) || str(e.title) || str(e.degree),
      right: str(e.location) || undefined,
      sub: str(e.school) ? str(e.degree) || undefined : undefined,
      subRight: str(e.dates) || undefined,
      bullets,
    };
  }
  if (kind === "experience") {
    return {
      id,
      title: str(e.role) || str(e.title),
      right: str(e.dates) || undefined,
      sub: str(e.company) || str(e.employer) || undefined,
      subRight: str(e.location) || undefined,
      bullets,
      stack: stack.length ? stack : undefined,
    };
  }
  if (kind === "projects") {
    return {
      id,
      title: str(e.name) || str(e.title),
      titleNote: stack.length ? stack.join(", ") : undefined,
      right: str(e.dates) || undefined,
      sub: str(e.subtitle) || undefined,
      subRight: str(e.location) || undefined,
      bullets,
      stack: stack.length ? stack : undefined,
    };
  }
  return {
    id,
    title: str(e.title) || str(e.name) || str(e.left),
    right: str(e.dates) || str(e.right) || undefined,
    sub: str(e.subtitle) || str(e.sub) || undefined,
    subRight: str(e.location) || str(e.subRight) || undefined,
    bullets,
  };
}

function skillGroups(skills: unknown): CvSkillGroup[] {
  if (Array.isArray(skills)) {
    const items = strList(skills);
    return items.length ? [{ group: "Skills", items }] : [];
  }
  if (!isObj(skills)) return [];
  return Object.entries(skills)
    .map(([group, items]) => ({ group: group.replace(/_/g, " "), items: strList(items) }))
    .filter((g) => g.items.length > 0);
}

/**
 * Projects stored facts (any era of the extractor) into a CvDoc. Order is the
 * CV's own (facts.section_order, written by the parser) and falls back to
 * Jake's order: Education, Experience, Projects, extras, Technical Skills.
 */
export function factsToDoc(facts: Record<string, unknown>): CvDoc {
  const headings = isObj(facts.headings) ? (facts.headings as Record<string, unknown>) : {};
  const heading = (k: Exclude<CvSectionKind, "other">) => str(headings[k]) || DEFAULT_HEADINGS[k];
  const built = new Map<string, CvSection>();

  const summary = str(facts.summary_signal) || str(facts.summary);
  if (summary) built.set("summary", { id: "summary", kind: "summary", heading: heading("summary"), text: summary });

  for (const kind of ["education", "experience", "projects"] as const) {
    const arr = facts[kind];
    if (!Array.isArray(arr)) continue;
    const entries = arr.filter(isObj).map((e, i) => entryFrom(kind, e, i)).filter((e) => e.title || e.sub || e.bullets.length);
    if (entries.length) built.set(kind, { id: kind, kind, heading: heading(kind), entries });
  }

  const extras: CvSection[] = [];
  // Legacy generic renderer shape: sections:[{heading, entries:[{left,right,sub,bullets}]}]
  const legacy = Array.isArray(facts.sections) ? facts.sections : [];
  const extraRaw = [...(Array.isArray(facts.extra_sections) ? facts.extra_sections : []), ...legacy];
  extraRaw.filter(isObj).forEach((s, si) => {
    const h = str(s.heading);
    if (!h) return;
    const entries = (Array.isArray(s.entries) ? s.entries : []).filter(isObj).map((e, i) => entryFrom("other", e, i));
    const lines = strList(s.lines ?? s.items);
    if (!entries.length && !lines.length) return;
    extras.push({ id: `x${si}`, kind: "other", heading: h, entries, lines });
  });

  const groups = skillGroups(facts.skills);
  if (groups.length) built.set("skills", { id: "skills", kind: "skills", heading: heading("skills"), groups });

  const sections: CvSection[] = [];
  const used = new Set<CvSection>();
  const take = (s: CvSection | undefined) => {
    if (s && !used.has(s)) {
      used.add(s);
      sections.push(s);
    }
  };
  // Summary always leads (Jake's template has none; a tailored summary sits on top).
  take(built.get("summary"));
  for (const key of strList(facts.section_order)) {
    const k = key.toLowerCase();
    take(built.get(k) ?? extras.find((x) => x.heading.toLowerCase() === k));
  }
  for (const k of ["education", "experience", "projects"]) take(built.get(k));
  extras.forEach(take);
  take(built.get("skills"));

  return { version: 1, name: str(facts.name) || "Your Name", contact: contactList(facts), sections };
}

// ---------------------------------------------------------------------------
// doc -> facts (keeps scoring / matching in step with the edited CV)
// ---------------------------------------------------------------------------

function splitStack(note: string | undefined): string[] {
  return (note ?? "").split(/\s*[,;|]\s*/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Writes the doc back into the facts shape every other module reads
 * (experience/projects/education/skills…). Keys the doc does not own
 * (level, location, …) are kept from `prev`.
 */
export function docToFacts(doc: CvDoc, prev: Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(prev ?? {}) };
  for (const k of ["experience", "projects", "education", "skills", "extra_sections", "sections", "summary_signal", "summary", "section_order", "headings"]) {
    delete out[k];
  }
  out.name = doc.name;
  const contact: Record<string, unknown> = {};
  const links: string[] = [];
  for (const c of doc.contact) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c) && !contact.email) contact.email = c;
    else if (/^\+?[\d\s().-]{6,}$/.test(c) && !contact.phone) contact.phone = c;
    else links.push(c);
  }
  contact.links = links;
  out.contact = contact;

  const order: string[] = [];
  const headings: Record<string, string> = {};
  const extras: Record<string, unknown>[] = [];
  for (const s of doc.sections) {
    if (s.kind === "summary") {
      if (s.text?.trim()) out.summary_signal = s.text.trim();
      continue;
    }
    if (s.kind === "other") {
      order.push(s.heading);
      extras.push({
        heading: s.heading,
        entries: (s.entries ?? []).map((e) => ({
          title: e.title,
          subtitle: e.sub ?? "",
          dates: e.right ?? "",
          location: e.subRight ?? "",
          bullets: e.bullets,
        })),
        lines: s.lines ?? [],
      });
      continue;
    }
    order.push(s.kind);
    if (s.heading && s.heading !== DEFAULT_HEADINGS[s.kind]) headings[s.kind] = s.heading;
    if (s.kind === "skills") {
      const skills: Record<string, string[]> = { ...((out.skills as Record<string, string[]>) ?? {}) };
      for (const g of s.groups ?? []) skills[g.group] = [...(skills[g.group] ?? []), ...g.items];
      out.skills = skills;
      continue;
    }
    const list = (out[s.kind] as Record<string, unknown>[] | undefined) ?? [];
    for (const e of s.entries ?? []) {
      if (s.kind === "education") {
        list.push({ school: e.title, location: e.right ?? "", degree: e.sub ?? "", dates: e.subRight ?? "", bullets: e.bullets });
      } else if (s.kind === "experience") {
        list.push({ role: e.title, dates: e.right ?? "", company: e.sub ?? "", location: e.subRight ?? "", stack: e.stack ?? [], bullets: e.bullets });
      } else {
        list.push({ name: e.title, stack: e.titleNote ? splitStack(e.titleNote) : e.stack ?? [], dates: e.right ?? "", location: e.subRight ?? "", subtitle: e.sub ?? "", bullets: e.bullets });
      }
    }
    out[s.kind] = list;
  }
  if (extras.length) out.extra_sections = extras;
  out.section_order = order;
  if (Object.keys(headings).length) out.headings = headings;
  for (const k of ["experience", "projects", "education"]) if (!out[k]) out[k] = [];
  if (!out.skills) out.skills = {};
  return out;
}

// ---------------------------------------------------------------------------
// validation (anything that reaches storage goes through here)
// ---------------------------------------------------------------------------

const LIMITS = { text: 2000, field: 300, bullets: 40, entries: 60, sections: 30, lines: 80, items: 120, contact: 12 };
const KINDS = new Set<CvSectionKind>(["summary", "education", "experience", "projects", "skills", "other"]);

function clip(v: unknown, max: number): string {
  return str(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, max);
}

/** Coerces untrusted input into a valid CvDoc (drops unknown keys, clips sizes). */
export function sanitizeDoc(input: unknown): CvDoc | null {
  if (!isObj(input)) return null;
  const sections = (Array.isArray(input.sections) ? input.sections : []).filter(isObj).slice(0, LIMITS.sections);
  const seen = new Set<string>();
  const uniq = (id: unknown, prefix: string) => {
    let v = clip(id, 40).replace(/[^\w-]/g, "");
    if (!v || seen.has(v)) v = newId(prefix);
    seen.add(v);
    return v;
  };
  const out: CvDoc = {
    version: 1,
    name: clip(input.name, LIMITS.field),
    contact: (Array.isArray(input.contact) ? input.contact : []).map((c) => clip(c, LIMITS.field)).filter(Boolean).slice(0, LIMITS.contact),
    sections: sections.map((s) => {
      const kind = KINDS.has(s.kind as CvSectionKind) ? (s.kind as CvSectionKind) : "other";
      const sec: CvSection = { id: uniq(s.id, "s"), kind, heading: clip(s.heading, LIMITS.field) };
      if (kind === "summary") sec.text = clip(s.text, LIMITS.text);
      if (kind === "skills") {
        sec.groups = (Array.isArray(s.groups) ? s.groups : [])
          .filter(isObj)
          .slice(0, 20)
          .map((g) => ({
            group: clip(g.group, 80),
            items: (Array.isArray(g.items) ? g.items : []).map((i) => clip(i, 80)).filter(Boolean).slice(0, LIMITS.items),
          }));
      }
      if (kind !== "summary" && kind !== "skills") {
        sec.entries = (Array.isArray(s.entries) ? s.entries : []).filter(isObj).slice(0, LIMITS.entries).map((e) => {
          const entry: CvEntry = {
            id: uniq(e.id, "e"),
            title: clip(e.title, LIMITS.field),
            bullets: (Array.isArray(e.bullets) ? e.bullets : []).map((b) => clip(b, LIMITS.text)).filter(Boolean).slice(0, LIMITS.bullets),
          };
          for (const k of ["titleNote", "right", "sub", "subRight"] as const) {
            const v = clip(e[k], LIMITS.field);
            if (v) entry[k] = v;
          }
          const stack = (Array.isArray(e.stack) ? e.stack : []).map((x) => clip(x, 80)).filter(Boolean).slice(0, 60);
          if (stack.length) entry.stack = stack;
          return entry;
        });
      }
      if (kind === "other") {
        sec.lines = (Array.isArray(s.lines) ? s.lines : []).map((l) => clip(l, LIMITS.field * 2)).filter(Boolean).slice(0, LIMITS.lines);
      }
      return sec;
    }),
  };
  return out;
}

// ---------------------------------------------------------------------------
// plain text (ATS simulation, AI context, honesty corpus)
// ---------------------------------------------------------------------------

export function docText(doc: CvDoc): string {
  const lines: string[] = [doc.name, doc.contact.join(" | ")];
  for (const s of doc.sections) {
    lines.push(s.heading);
    if (s.text) lines.push(s.text);
    for (const e of s.entries ?? []) {
      lines.push([e.title, e.titleNote, e.right].filter(Boolean).join(" "));
      if (e.sub || e.subRight) lines.push([e.sub, e.subRight].filter(Boolean).join(" "));
      lines.push(...e.bullets);
    }
    lines.push(...(s.lines ?? []));
    for (const g of s.groups ?? []) lines.push(`${g.group}: ${g.items.join(", ")}`);
  }
  return lines.filter(Boolean).join("\n");
}

/** All skill items of the doc, in printed order. */
export function docSkills(doc: CvDoc): string[] {
  return doc.sections.flatMap((s) => (s.groups ?? []).flatMap((g) => g.items));
}

// ---------------------------------------------------------------------------
// tailoring (draft = base doc + summary + skill order + bullet selection)
// ---------------------------------------------------------------------------

export interface DocTailoring {
  summary?: string;
  skillsOrder?: string[];
  selectedBullets?: Set<string> | null;
}

export function tailorDoc(base: CvDoc, t: DocTailoring): CvDoc {
  const doc: CvDoc = JSON.parse(JSON.stringify(base)) as CvDoc;
  const rank = new Map((t.skillsOrder ?? []).map((s, i) => [s.toLowerCase(), i]));
  for (const s of doc.sections) {
    if (s.kind === "skills" && rank.size) {
      for (const g of s.groups ?? []) {
        g.items = g.items
          .map((it, i) => ({ it, i, r: rank.get(it.toLowerCase()) ?? Number.MAX_SAFE_INTEGER }))
          .sort((a, b) => a.r - b.r || a.i - b.i)
          .map((x) => x.it);
      }
    }
    if (t.selectedBullets && (s.kind === "experience" || s.kind === "projects")) {
      for (const e of s.entries ?? []) {
        const kept = e.bullets.filter((b) => t.selectedBullets!.has(b));
        // A role never ships bare: keep its lead bullet when none was selected.
        e.bullets = kept.length || s.kind === "projects" ? kept : e.bullets.slice(0, 1);
      }
    }
  }
  if (t.summary !== undefined) {
    const summary = t.summary.trim();
    const existing = doc.sections.find((s) => s.kind === "summary");
    if (existing) existing.text = summary;
    else if (summary) doc.sections.unshift({ id: "summary", kind: "summary", heading: DEFAULT_HEADINGS.summary, text: summary });
  }
  return doc;
}

// ---------------------------------------------------------------------------
// Jake's Resume stylesheet, scoped to .jr-page (used by the PDF and the app)
// ---------------------------------------------------------------------------

export const CV_FONT_FILES = [
  { weight: 400, style: "normal", file: "cmu-serif-latin-500-normal.woff2" },
  { weight: 400, style: "italic", file: "cmu-serif-latin-500-italic.woff2" },
  { weight: 700, style: "normal", file: "cmu-serif-latin-700-normal.woff2" },
  { weight: 700, style: "italic", file: "cmu-serif-latin-700-italic.woff2" },
] as const;

/** @font-face rules for CMU Serif (Computer Modern, OFL); `src` maps file -> URL. */
export function cvFontFaceCss(src: (file: string) => string): string {
  return CV_FONT_FILES.map(
    (f) => `@font-face{font-family:"CMU Serif";font-style:${f.style};font-weight:${f.weight};font-display:block;src:url(${src(f.file)}) format("woff2");}`
  ).join("\n");
}

export const CV_CSS = `
.jr-page{font-family:"CMU Serif","Latin Modern Roman","Computer Modern",Georgia,"Times New Roman",serif;font-size:11pt;line-height:1.22;color:#000;text-align:left;font-kerning:normal;-webkit-font-smoothing:antialiased;}
.jr-page *{box-sizing:border-box;}
.jr-page a{color:inherit;text-decoration:underline;text-underline-offset:1.5pt;text-decoration-thickness:.4pt;}
.jr-head{text-align:center;margin:0 0 2pt;}
.jr-name{font-size:24.88pt;font-weight:700;line-height:1.1;margin:0;}
.jr-contact{font-size:10pt;margin:3pt 0 0;}
.jr-sep{margin:0 .3em;}
.jr-section{margin:0;}
.jr-h{font-size:14.4pt;font-weight:400;letter-spacing:.3pt;line-height:1.15;margin:9pt 0 4pt;padding:0 0 1pt;border-bottom:.5pt solid #000;}
.jr-sc{font-size:.8em;}
.jr-h.cv-ed{font-variant:small-caps;}
.jr-list{list-style:none;margin:0;padding:0 0 0 .15in;}
.jr-entry{margin:0 0 3pt;break-inside:avoid-page;}
.jr-row{display:flex;justify-content:space-between;align-items:baseline;gap:10pt;width:97%;}
.jr-row>span:last-child{white-space:nowrap;text-align:right;}
.jr-title{font-weight:700;}
.jr-note{font-style:italic;}
.jr-sub{font-style:italic;font-size:10pt;}
.jr-proj{font-size:10pt;}
.jr-bullets{list-style:none;margin:1pt 0 4pt;padding:0 0 0 1.55em;font-size:10pt;}
.jr-bullets>li{position:relative;margin:0 0 1pt;}
.jr-bullets>li::before{content:"\\2022";position:absolute;left:-1.05em;top:-.05em;font-size:.72em;line-height:1.75;}
.jr-text{font-size:10pt;margin:0 0 2pt;padding:0 0 0 .15in;}
.jr-lines{list-style:none;margin:0 0 2pt;padding:0 0 0 .15in;font-size:10pt;}
.jr-lines>li{margin:0 0 1pt;}
.jr-skills{font-size:10pt;margin:0;padding:0 0 0 .15in;}
.jr-skills>div{margin:0 0 1pt;}
.jr-skills b{font-weight:700;}
`;

// ---------------------------------------------------------------------------
// HTML render (PDF). Every string is escaped; only http(s)/mailto become links.
// ---------------------------------------------------------------------------

export function esc(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Small caps as real glyphs: a full-size capital, then the rest of the word
 * as smaller capitals. Never CSS font-variant: Chromium synthesizes those
 * glyphs and PDF text extraction (pdf.js, many ATS) reads them as nothing.
 */
export function smallCapsParts(text: string): { cap: string; rest: string; space: boolean }[] {
  return text.split(/(\s+)/).filter(Boolean).map((w) =>
    /^\s+$/.test(w) ? { cap: "", rest: "", space: true } : { cap: w.slice(0, 1).toUpperCase(), rest: w.slice(1).toUpperCase(), space: false }
  );
}

function smallCapsHtml(text: string): string {
  return smallCapsParts(text)
    .map((p) => (p.space ? " " : `${esc(p.cap)}${p.rest ? `<span class="jr-sc">${esc(p.rest)}</span>` : ""}`))
    .join("");
}

/** href for a contact item, or null when it should stay plain text. */
export function contactHref(v: string): string | null {
  const t = v.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return `mailto:${t}`;
  const withScheme = /^https?:\/\//i.test(t)
    ? t
    : /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t) && !/^\d/.test(t)
      ? `https://${t}`
      : null;
  if (!withScheme) return null;
  try {
    const u = new URL(withScheme);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** What a contact item prints as (scheme and "www." dropped). */
export function contactLabel(v: string): string {
  return v.trim().replace(/^mailto:/i, "").replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
}

function renderEntry(kind: CvSectionKind, e: CvEntry): string {
  const bullets = e.bullets.length ? `<ul class="jr-bullets">${e.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : "";
  if (kind === "projects") {
    const sub = e.sub || e.subRight ? `<div class="jr-row jr-sub"><span>${esc(e.sub ?? "")}</span><span>${esc(e.subRight ?? "")}</span></div>` : "";
    return `<li class="jr-entry"><div class="jr-row jr-proj"><span><span class="jr-title">${esc(e.title)}</span>${e.titleNote ? ` | <span class="jr-note">${esc(e.titleNote)}</span>` : ""}</span><span>${esc(e.right ?? "")}</span></div>${sub}${bullets}</li>`;
  }
  const sub = e.sub || e.subRight ? `<div class="jr-row jr-sub"><span>${esc(e.sub ?? "")}</span><span>${esc(e.subRight ?? "")}</span></div>` : "";
  return `<li class="jr-entry"><div class="jr-row"><span class="jr-title">${esc(e.title)}</span><span>${esc(e.right ?? "")}</span></div>${sub}${bullets}</li>`;
}

export function renderSectionHtml(s: CvSection): string {
  let body = "";
  if (s.kind === "summary") {
    if (!s.text?.trim()) return "";
    body = `<p class="jr-text">${esc(s.text)}</p>`;
  } else if (s.kind === "skills") {
    const groups = (s.groups ?? []).filter((g) => g.items.length);
    if (!groups.length) return "";
    body = `<div class="jr-skills">${groups.map((g) => `<div><b>${esc(g.group)}</b>: ${esc(g.items.join(", "))}</div>`).join("")}</div>`;
  } else {
    const entries = s.entries ?? [];
    const lines = s.lines ?? [];
    if (!entries.length && !lines.length) return "";
    body = `${entries.length ? `<ul class="jr-list">${entries.map((e) => renderEntry(s.kind, e)).join("")}</ul>` : ""}${lines.length ? `<ul class="jr-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}`;
  }
  return `<section class="jr-section"><h2 class="jr-h">${smallCapsHtml(s.heading)}</h2>${body}</section>`;
}

/** The printable page body (no <html> wrapper). */
export function renderDocBody(doc: CvDoc): string {
  const contact = doc.contact
    .filter(Boolean)
    .map((c) => {
      const href = contactHref(c);
      return href ? `<a href="${esc(href)}">${esc(contactLabel(c))}</a>` : esc(c);
    })
    .join(`<span class="jr-sep">|</span>`);
  return `<div class="jr-page"><header class="jr-head"><h1 class="jr-name">${esc(doc.name)}</h1>${contact ? `<div class="jr-contact">${contact}</div>` : ""}</header>${doc.sections.map(renderSectionHtml).join("")}</div>`;
}

/** A complete, self-contained A4 document for the PDF renderer. */
export function renderDocHtml(doc: CvDoc, opts: { fontCss?: string } = {}): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(doc.name)} - CV</title>
<style>
${opts.fontCss ?? ""}
@page{size:A4;margin:12.7mm 12.7mm 12mm;}
html,body{margin:0;padding:0;background:#fff;}
${CV_CSS}
</style></head>
<body>${renderDocBody(doc)}</body></html>`;
}

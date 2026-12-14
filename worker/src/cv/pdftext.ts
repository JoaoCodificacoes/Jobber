// Layout-aware CV text from a PDF. pdf.js' `hasEOL` is unreliable for LaTeX
// output (Jake's Resume and friends), so lines are rebuilt from glyph
// positions instead, and the things a plain text dump loses are restored:
//   - wrapped bullets are re-joined into one line (the parser needs them whole)
//   - right-aligned columns (dates/locations) are kept apart with a tab
//   - hyperlink targets hidden behind labels ("LinkedIn") are inlined
//   - LaTeX spacing accents ("T´ecnico") and ligatures ("ﬁ") are repaired

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

export interface PdfLink {
  url: string;
  rect: [number, number, number, number]; // x1, y1, x2, y2 (PDF space)
}

export interface PdfPage {
  items: PdfTextItem[];
  links: PdfLink[];
}

export const BULLET_GLYPHS = ["•", "∙", "·", "▪", "◦", "‣", "●", "○", "■", "□", "–", "-", "*", "", ""];

const LIGATURES: Record<string, string> = { "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st" };
const SPACING_ACCENTS: Record<string, string> = {
  "´": "́", "`": "̀", "ˆ": "̂", "^": "̂", "˜": "̃", "~": "̃",
  "¨": "̈", "¸": "̧", "˚": "̊", "ˇ": "̌", "˘": "̆", "¯": "̄", "˙": "̇",
};

/** Repairs TeX-style detached accents and ligatures, then NFC-normalizes. */
export function repairGlyphs(s: string): string {
  let out = s.replace(/[ﬀﬁﬂﬃﬄﬅﬆ]/g, (m) => LIGATURES[m] ?? m);
  // "´e" / "´ e" -> "é"; LaTeX puts the accent glyph before the base letter.
  out = out.replace(/([´`ˆ˜¨¸˚ˇ˘¯˙])\s?([A-Za-zıȷ])/g, (_m, acc: string, ch: string) => {
    const base = ch === "ı" ? "i" : ch === "ȷ" ? "j" : ch;
    return (base + SPACING_ACCENTS[acc]).normalize("NFC");
  });
  // pdf.js sometimes emits the base letter first: "e´" when the accent sits
  // after it in the stream; only fix when the result is a real precomposed char.
  out = out.replace(/([A-Za-z])([´¨ˆ˜`])(?=[a-z])/g, (m, ch: string, acc: string) => {
    const c = (ch + SPACING_ACCENTS[acc]).normalize("NFC");
    return c.length === 1 ? c : m;
  });
  return out.normalize("NFC");
}

interface Line {
  y: number;
  size: number;
  items: PdfTextItem[];
}

function groupLines(items: PdfTextItem[]): Line[] {
  const sorted = items
    .filter((i) => i.str !== "")
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const it of sorted) {
    const size = Math.max(it.fontSize, 1);
    // Join the closest line within tolerance. Tiny vertically-centred bullets
    // ($\vcenter{\hbox{\tiny$\bullet$}}$) sit a few points above the baseline.
    let best: Line | null = null;
    let bestD = Infinity;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) {
      const l = lines[i];
      const d = Math.abs(l.y - it.y);
      // Mixed sizes (a 25pt name over a 10pt contact line) use the smaller
      // size, except for bullet glyphs, which are tiny and offset.
      const tol = isBulletGlyph(it.str) ? Math.max(l.size, size) * 0.55 : Math.min(l.size, size) * 0.6;
      if (d <= tol && d < bestD) {
        best = l;
        bestD = d;
      }
    }
    if (best) {
      best.items.push(it);
      if (it.str.trim() && size > best.size) {
        best.size = size;
        best.y = it.y;
      }
    } else {
      lines.push({ y: it.y, size, items: [it] });
    }
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

interface BuiltLine {
  text: string;
  x: number; // left edge of the first non-bullet glyph
  right: number; // right edge of the last glyph
  bullet: boolean;
  size: number;
}

function isBulletGlyph(s: string): boolean {
  const t = s.trim();
  return t.length === 1 && BULLET_GLYPHS.includes(t);
}

function buildLine(l: Line, links: PdfLink[]): BuiltLine {
  let text = "";
  let prevEnd: number | null = null;
  let x: number | null = null;
  let bullet = false;
  const first = l.items.find((i) => i.str.trim());
  if (first && isBulletGlyph(first.str)) bullet = true;
  const linkDone = new Set<PdfLink>();
  for (const it of l.items) {
    const raw = it.str;
    if (bullet && it === first) {
      prevEnd = it.x + it.width;
      continue;
    }
    if (x === null && raw.trim()) x = it.x;
    if (prevEnd !== null && text) {
      const gap = it.x - prevEnd;
      const em = Math.max(l.size, it.fontSize);
      if (gap > em * 1.6) text = text.replace(/\s+$/, "") + "\t";
      else if (gap > em * 0.12 && !/\s$/.test(text) && !/^\s/.test(raw)) text += " ";
    }
    text += raw;
    if (raw.trim()) prevEnd = it.x + it.width;
    // Inline the target of a hyperlink whose label hides it.
    for (const ln of links) {
      if (linkDone.has(ln)) continue;
      const [x1, y1, x2, y2] = ln.rect;
      const cx = it.x + it.width / 2;
      if (cx < Math.min(x1, x2) - 1 || cx > Math.max(x1, x2) + 1) continue;
      if (it.y < Math.min(y1, y2) - l.size || it.y > Math.max(y1, y2) + 1) continue;
      // Only after the last item of the label.
      const rest = l.items.slice(l.items.indexOf(it) + 1).filter((o) => o.str.trim());
      const nextInside = rest[0] && rest[0].x + rest[0].width / 2 <= Math.max(x1, x2) + 1 && rest[0].x >= Math.min(x1, x2) - 1;
      if (nextInside) continue;
      linkDone.add(ln);
      const label = text.toLowerCase();
      const target = ln.url.replace(/^mailto:/i, "");
      const bare = target.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "").toLowerCase();
      if (!label.includes(bare) && !label.includes(target.toLowerCase())) text += ` (${target})`;
    }
  }
  if (!bullet) {
    const t = text.trimStart();
    if (t && isBulletGlyph(t[0]) && /^\S\s/.test(t)) {
      bullet = true;
      text = t.slice(1);
    }
  }
  const last = [...l.items].reverse().find((i) => i.str.trim());
  return {
    text: repairGlyphs(text.replace(/[^\S\t]+/g, " ").replace(/ ?\t ?/g, "\t").trim()),
    x: x ?? (first?.x ?? 0),
    right: last ? last.x + last.width : 0,
    bullet,
    size: l.size,
  };
}

/**
 * Rebuilds readable lines from positioned text items. Bullet lines start with
 * "• "; a wrapped bullet's continuation lines are merged into it.
 */
export function layoutText(pages: PdfPage[]): string {
  const out: string[] = [];
  for (const page of pages) {
    const built = groupLines(page.items).map((l) => buildLine(l, page.links)).filter((b) => b.text);
    if (!built.length) continue;
    const maxRight = Math.max(...built.map((b) => b.right));
    let prev: BuiltLine | null = null;
    for (const b of built) {
      // Continuation of a wrapped bullet: same indent as the bullet's text,
      // previous line ran (nearly) to the right margin, no tab column.
      if (
        prev?.bullet &&
        !b.bullet &&
        !b.text.includes("\t") &&
        !prev.text.includes("\t") &&
        Math.abs(b.x - prev.x) <= Math.max(2, b.size * 0.3) &&
        prev.right >= maxRight * 0.85 &&
        Math.abs(b.size - prev.size) < 1.5
      ) {
        const joined: string = prev.text.endsWith("-") && /^[a-z]/.test(b.text) ? prev.text.slice(0, -1) + b.text : `${prev.text} ${b.text}`;
        prev.text = joined;
        prev.right = b.right;
        out[out.length - 1] = `• ${joined}`;
        continue;
      }
      out.push(b.bullet ? `• ${b.text}` : b.text);
      prev = b;
    }
    out.push("");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const PDF_MAX_BYTES = 4_000_000;

interface PdfJsTextItem {
  str?: string;
  transform: number[];
  width: number;
}

/** Extracts layout-aware text from a PDF (one parse; text + link annotations). */
export async function extractPdfLayoutText(data: ArrayBuffer): Promise<string> {
  if (data.byteLength === 0) throw new Error("empty PDF");
  if (data.byteLength > PDF_MAX_BYTES) throw new Error("PDF too large (max 4 MB)");
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(data));
  const pages: PdfPage[] = [];
  try {
    for (let n = 1; n <= Math.min(pdf.numPages, 6); n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const raw of content.items as unknown[]) {
        const it = raw as PdfJsTextItem;
        if (typeof it.str !== "string" || !Array.isArray(it.transform)) continue;
        const [, , c, d, e, f] = it.transform;
        items.push({ str: it.str, x: e, y: f, width: it.width, fontSize: Math.hypot(c, d) });
      }
      const links: PdfLink[] = [];
      try {
        const annots = (await page.getAnnotations()) as { subtype?: string; url?: string; unsafeUrl?: string; rect?: number[] }[];
        for (const a of annots) {
          const url = a.url ?? a.unsafeUrl;
          if (a.subtype === "Link" && typeof url === "string" && /^(https?:|mailto:)/i.test(url) && Array.isArray(a.rect)) {
            links.push({ url, rect: [a.rect[0], a.rect[1], a.rect[2], a.rect[3]] });
          }
        }
      } catch {
        /* annotations are a bonus */
      }
      pages.push({ items, links });
    }
  } finally {
    await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
  }
  return layoutText(pages);
}

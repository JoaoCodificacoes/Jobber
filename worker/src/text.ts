const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  ndash: "–", mdash: "—", hellip: "…", bull: "•",
};

function decodeEntitiesOnce(s: string): string {
  return s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (m, dec, hex, name) => {
    if (dec !== undefined || hex !== undefined) {
      const cp = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return m;
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return NAMED[name] ?? NAMED[String(name).toLowerCase()] ?? m;
  });
}

// Converts (possibly entity-encoded) HTML to readable plain text.
// Entities are decoded FIRST so that entity-encoded markup (`&lt;p&gt;`)
// becomes real tags that are then converted/stripped.
export function htmlToText(input: string): string {
  if (!input) return "";
  let s = decodeEntitiesOnce(input);
  s = s
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|ul|ol|h[1-6]|tr)\s*>/gi, "\n")
    .replace(/<(p|div|h[1-6]|ul|ol)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  // Decode once more for double-encoded text (e.g. &amp;nbsp;), after tags are gone.
  s = decodeEntitiesOnce(s);
  return s
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

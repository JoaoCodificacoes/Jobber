export interface DigestRow {
  tier: string;
  company: string;
  title: string;
  city: string | null;
  country: string | null;
  level: string | null;
  categories?: string | null;
  url: string;
  fit?: number | null;
  quality?: number | null;
  quality_flags?: string | null;
}

function parseCategories(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

const TIER_LABEL: Record<string, string> = {
  A: "Tier A — Portugal / remote-Europe",
  B: "Tier B — Dublin / London / Amsterdam",
  C: "Tier C — rest of Europe",
};

export function renderMarkdown(rows: DigestRow[], sinceLabel: string): string {
  const lines: string[] = [`# Jobber digest — new roles since ${sinceLabel}`, ""];
  const tiers = ["A", "B", "C"];
  const fits = rows.map((r) => r.fit).filter((f): f is number => f != null).sort((a, b) => a - b);
  // Layer-3 calibration: within-round percentile of fit, computed at read
  // time; the raw fit stays stored (a stored percentile would drift).
  const percentile = (fit: number) =>
    fits.length < 2 ? null : Math.round((100 * fits.filter((f) => f < fit).length) / fits.length);
  for (const tier of tiers) {
    const group = rows.filter((r) => r.tier === tier);
    if (group.length === 0) continue;
    lines.push(`## ${TIER_LABEL[tier]} (${group.length})`, "");
    for (const r of group) {
      const loc = [r.city, r.country === "remote-eu" ? "remote" : r.country]
        .filter(Boolean)
        .join(", ");
      const cats = parseCategories(r.categories);
      const catTags = cats.length > 0 ? " " + cats.map((c) => `[${c}]`).join("") : "";
      const level = r.level === "senior" ? " [senior]" : "";
      const pct = r.fit != null ? percentile(r.fit) : null;
      const score = r.fit != null ? ` (fit ${r.fit}${pct != null ? ` · p${pct}` : ""}${r.quality != null ? `/q ${r.quality}` : ""}${r.quality_flags ? " " + r.quality_flags : ""})` : "";
      lines.push(`- **${r.company}** — [${r.title}](${r.url})${catTags}${level}${score} · ${loc}`);
    }
    lines.push("");
  }
  const senior = rows.filter((r) => r.level === "senior").length;
  if (rows.length === 0) lines.push("No new roles matched. Nothing was dropped silently; check `runs` for per-board details.");
  else {
    lines.push(
      `Total new: ${rows.length}. Senior-labeled (kept, excluded from junior filter later): ${senior}.`,
      "All links are board URLs from the live feeds at fetch time; Step 3 adds link checks."
    );
  }
  return lines.join("\n");
}

import type { CompBreakdown } from "../types";

export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Only absolute http(s) URLs may become an href; anything else collapses to "#".
 */
export function safeUrl(u: unknown): string {
  try {
    const parsed = new URL(String(u ?? "").trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "#";
  } catch {
    return "#";
  }
}

export function parseCats(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function firstCity(city: string | null | undefined, country?: string | null): string {
  if (city && city.trim()) {
    return city.split(";")[0].trim();
  }
  return country?.trim() || "Europe";
}

export function daysAgo(ts: number | null | undefined): string {
  if (!ts) return "";
  const diff = Math.max(0, Math.floor((Date.now() / 1000 - ts) / 86400));
  if (diff === 0) return "Today";
  if (diff === 1) return "1d ago";
  return `${diff}d ago`;
}

export function totalComp(comp: CompBreakdown | undefined): number {
  if (!comp) return 0;
  return (Number(comp.base) || 0) + (Number(comp.equity) || 0) + (Number(comp.bonus) || 0);
}

export function companyInitial(company: string): string {
  const trimmed = company.trim();
  return trimmed ? trimmed[0].toUpperCase() : "J";
}

export function formatQualityFlags(raw: string | null | undefined): string {
  if (!raw || raw === "[]") return "";
  return String(raw).replace(/[\[\]"]/g, "").slice(0, 60);
}

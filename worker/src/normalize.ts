import { resolveLocation, tierFor } from "./countries.js";
import { classifyCategories, isSoftwareEngineeringRole } from "./categories.js";
import { classifyLevel } from "./levels.js";
import type { NormalizedJob, RawJob } from "./types.js";

// sha256 via Web Crypto (available in Workers and Node 22+).
export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// List-level hash (DESIGN.md §4): computed before any description fetch.
// Board (boardType:slug) is included: two companies posting the same title in
// the same city are different jobs, not reposts (validated: "Backend Engineer
// - Data Platform" / Stockholm existed on two boards at once).
// Full description hash (with boilerplate strip) lands with Step 3 scoring.
export async function listHash(
  board: string,
  title: string,
  country: string | null,
  city: string | null,
  level: string | null
): Promise<string> {
  return sha256Hex(
    [board, title.trim().toLowerCase(), country ?? "", city ?? "", level ?? ""].join("‖")
  );
}

export async function normalizeRaw(
  boardType: string,
  slug: string,
  company: string,
  raw: RawJob
): Promise<NormalizedJob | null> {
  if (!isSoftwareEngineeringRole(raw.title)) return null; // non-SWE -> drop at ingestion
  const geo = resolveLocation(raw.locationText);
  const tier = tierFor(geo.country);
  if (tier === null) return null; // outside Europe -> drop (runs.notes tracks drops)
  const level = classifyLevel(raw.title);
  const city = raw.locationText.trim() || null;
  const hash = await listHash(`${boardType}:${slug}`, raw.title, geo.country, city, level);
  return {
    board: `${boardType}:${slug}`,
    jobId: raw.externalId,
    title: raw.title.trim(),
    locationText: raw.locationText.trim(),
    country: geo.country,
    city,
    tier,
    level,
    categories: classifyCategories(raw.title, company),
    url: raw.url,
    repostHash: hash,
    publishedAt: raw.publishedAt ?? null,
  };
}

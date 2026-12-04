// Search profile config (profiles.config_json). DEFAULT_PROFILE in ai.ts is the
// fallback when there is no row, the JSON is unparseable, or a field is invalid.
import { DEFAULT_PROFILE, type ProfileConfig } from "./ai.js";
import { classifyLevel } from "./levels.js";

export const PROFILE_TIERS = ["A", "B", "C"] as const;
export const LIMITS = {
  queryMax: 500,
  itemMax: 60,
  listMax: 30,
} as const;

const LIST_KEYS = ["roles", "levels", "exclude_levels", "dealbreakers"] as const;

type Partialish = Partial<Record<keyof ProfileConfig, unknown>>;

function cleanList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") return null;
    const s = item.trim();
    if (!s) continue;
    if (s.length > LIMITS.itemMax) return null;
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > LIMITS.listMax) return null;
  return out;
}

function cleanTiers(v: unknown): string[] | null {
  const list = cleanList(v);
  if (!list) return null;
  const tiers = list.map((t) => t.toUpperCase());
  if (tiers.length === 0 || tiers.some((t) => !(PROFILE_TIERS as readonly string[]).includes(t))) return null;
  return PROFILE_TIERS.filter((t) => tiers.includes(t));
}

/**
 * Strict validation for PUT /profile. Every provided field must be valid;
 * missing fields keep the value from `base`. Returns the merged config or a
 * list of errors.
 */
export function validateProfileInput(
  input: unknown,
  base: ProfileConfig = DEFAULT_PROFILE
): { ok: true; config: ProfileConfig } | { ok: false; errors: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["body must be a JSON object"] };
  }
  const src = input as Partialish;
  const errors: string[] = [];
  const config: ProfileConfig = { ...base };

  if (src.query !== undefined) {
    if (typeof src.query !== "string" || !src.query.trim()) errors.push("query must be a non-empty string");
    else if (src.query.trim().length > LIMITS.queryMax) errors.push(`query must be at most ${LIMITS.queryMax} chars`);
    else config.query = src.query.trim();
  }
  for (const key of LIST_KEYS) {
    if (src[key] === undefined) continue;
    const list = cleanList(src[key]);
    if (!list) errors.push(`${key} must be an array of at most ${LIMITS.listMax} strings of at most ${LIMITS.itemMax} chars`);
    else config[key] = list;
  }
  if (src.tiers !== undefined) {
    const tiers = cleanTiers(src.tiers);
    if (!tiers) errors.push(`tiers must be a non-empty subset of ${PROFILE_TIERS.join(", ")}`);
    else config.tiers = tiers;
  }
  return errors.length ? { ok: false, errors } : { ok: true, config };
}

/**
 * Lenient merge for stored config: each valid field overrides the default,
 * invalid/missing fields fall back to DEFAULT_PROFILE individually.
 */
export function mergeProfileConfig(raw: unknown): ProfileConfig {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { ...DEFAULT_PROFILE };
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ...DEFAULT_PROFILE };
  const src = obj as Partialish;
  const config: ProfileConfig = { ...DEFAULT_PROFILE };
  if (typeof src.query === "string" && src.query.trim() && src.query.trim().length <= LIMITS.queryMax) {
    config.query = src.query.trim();
  }
  for (const key of LIST_KEYS) {
    const list = cleanList(src[key]);
    if (list) config[key] = list;
  }
  const tiers = cleanTiers(src.tiers);
  if (tiers) config.tiers = tiers;
  return config;
}

export async function loadProfileConfig(db: D1Database, profileId: number): Promise<ProfileConfig> {
  try {
    const row = await db
      .prepare("SELECT config_json FROM profiles WHERE id = ?")
      .bind(profileId)
      .first<{ config_json: string }>();
    if (!row) return { ...DEFAULT_PROFILE };
    return mergeProfileConfig(row.config_json);
  } catch {
    return { ...DEFAULT_PROFILE };
  }
}

/**
 * Stored config_json may hold other keys (cv_facts_ref, answers_ref); keep
 * them and overwrite only the search-profile fields.
 */
export function mergeIntoStoredJson(existing: string | null | undefined, config: ProfileConfig): string {
  let obj: Record<string, unknown> = {};
  if (existing) {
    try {
      const parsed = JSON.parse(existing);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed;
    } catch {
      /* replace unparseable JSON */
    }
  }
  return JSON.stringify({ ...obj, ...config });
}

/**
 * Map free-text exclude_levels onto the classifier buckets that jobs.level
 * holds (junior | mid | senior). "staff", "lead", "manager" ... -> senior.
 * Unrecognised words are ignored rather than mapped to "mid".
 */
export function skipLevels(profile: ProfileConfig): string[] {
  const out = new Set<string>();
  for (const e of profile.exclude_levels) {
    const s = e.trim().toLowerCase();
    if (s === "junior" || s === "mid" || s === "senior") {
      out.add(s);
      continue;
    }
    const bucket = classifyLevel(s);
    if (bucket && (bucket !== "mid" || /^mid\b/.test(s))) out.add(bucket);
  }
  return [...out];
}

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

// ---- Principal -> profile resolution (DESIGN.md §7) ----

import type { Principal } from "./auth.js";
export const OWNER_PROFILE_ID = 1;

export interface ResolvedProfile {
  profileId: number;
  userId: number | null; // internal users.id; null for the legacy token
  isAdmin: boolean;
}

interface PolicyEnv {
  DB: D1Database;
}

interface UserProfileRow {
  user_id: number;
  is_admin: number;
  profile_id: number | null;
}

async function lookupUser(db: D1Database, clerkUserId: string): Promise<UserProfileRow | null> {
  return db
    .prepare(
      `SELECT u.id AS user_id, u.is_admin AS is_admin,
              (SELECT p.id FROM profiles p WHERE p.user_id = u.id ORDER BY p.id LIMIT 1) AS profile_id
       FROM users u WHERE u.clerk_user_id = ?`
    )
    .bind(clerkUserId)
    .first<UserProfileRow>();
}

// Create the user's profile unless one exists, then return the first one.
// The check and the insert are one statement: D1 runs writes one at a time,
// so the parallel first requests after a sign-up cannot each insert a
// profile (an empty duplicate would still be scored every night).
async function createProfile(db: D1Database, userId: number): Promise<number> {
  await db
    .prepare(
      `INSERT INTO profiles (user_id, config_json)
       SELECT ?, '{}' WHERE NOT EXISTS (SELECT 1 FROM profiles WHERE user_id = ?)`
    )
    .bind(userId, userId)
    .run();
  const row = await db
    .prepare("SELECT id FROM profiles WHERE user_id = ? ORDER BY id LIMIT 1")
    .bind(userId)
    .first<{ id: number }>();
  if (!row) throw new Error("profile insert left no profile");
  return row.id;
}

export async function resolveProfile(
  env: PolicyEnv,
  auth: Principal
): Promise<ResolvedProfile | null> {
  if (auth.via === "token") {
    return { profileId: OWNER_PROFILE_ID, userId: null, isAdmin: true };
  }
  if (!auth.userId) return null;

  let row = await lookupUser(env.DB, auth.userId);
  if (!row) {
    // Open registration: any authenticated Clerk user is auto-provisioned
    // (non-admin user + fresh empty profile) on first request.
    // INSERT OR IGNORE: a concurrent first request may have created it.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (clerk_user_id, display_name, is_admin, created_at) VALUES (?, NULL, 0, ?)"
    )
      .bind(auth.userId, Math.floor(Date.now() / 1000))
      .run();
    row = await lookupUser(env.DB, auth.userId);
    if (!row) return null;
  }

  const profileId = row.profile_id ?? (await createProfile(env.DB, row.user_id));
  return { profileId, userId: row.user_id, isAdmin: row.is_admin === 1 };
}

// Principal -> profile mapping and access policy (DESIGN.md §7):
// clerk_user_id -> users.id -> profiles.id; every request-scoped query uses
// the resolved profile id instead of a hardcoded owner id.
//
// Policy:
// - Legacy DIGEST_TOKEN = the owner: profile 1, admin.
// - A Clerk user with an existing users row gets in (their first profile;
//   one is created if the row has none). Admin iff users.is_admin = 1.
// - A Clerk user listed in ALLOWED_CLERK_USER_IDS (comma-separated var) is
//   auto-provisioned (users row, is_admin = 0, plus an empty profile) on the
//   first request.
// - Any other Clerk user is denied (the caller answers 403).

import type { Principal } from "./auth.js";

export const OWNER_PROFILE_ID = 1;

export interface ResolvedProfile {
  profileId: number;
  userId: number | null; // internal users.id; null for the legacy token
  isAdmin: boolean;
}

interface PolicyEnv {
  DB: D1Database;
  ALLOWED_CLERK_USER_IDS?: string;
}

export function parseAllowList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  );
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

async function createProfile(db: D1Database, userId: number): Promise<number> {
  const row = await db
    .prepare("INSERT INTO profiles (user_id, config_json) VALUES (?, '{}') RETURNING id")
    .bind(userId)
    .first<{ id: number }>();
  if (!row) throw new Error("profile insert returned no id");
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
    if (!parseAllowList(env.ALLOWED_CLERK_USER_IDS).has(auth.userId)) return null;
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

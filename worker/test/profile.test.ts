import { describe, expect, it } from "vitest";
import { parseAllowList, resolveProfile } from "../src/profile.js";

// Minimal in-memory stand-in for the users/profiles tables, answering exactly
// the statements profile.ts issues.
function mockDb(seed: {
  users?: { id: number; clerk_user_id: string; is_admin: number }[];
  profiles?: { id: number; user_id: number }[];
} = {}) {
  const users = [...(seed.users ?? [])];
  const profiles = [...(seed.profiles ?? [])];
  const writes: string[] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) {
          args = a;
          return stmt;
        },
        async first<T>(): Promise<T | null> {
          if (sql.includes("FROM users u WHERE u.clerk_user_id = ?")) {
            const u = users.find((x) => x.clerk_user_id === args[0]);
            if (!u) return null;
            const p = profiles.filter((x) => x.user_id === u.id).sort((a, b) => a.id - b.id)[0];
            return { user_id: u.id, is_admin: u.is_admin, profile_id: p?.id ?? null } as T;
          }
          if (sql.startsWith("INSERT INTO profiles")) {
            writes.push("profile");
            const id = Math.max(0, ...profiles.map((p) => p.id)) + 1;
            profiles.push({ id, user_id: args[0] as number });
            return { id } as T;
          }
          throw new Error(`unexpected first(): ${sql}`);
        },
        async run() {
          if (sql.startsWith("INSERT OR IGNORE INTO users")) {
            writes.push("user");
            if (!users.some((u) => u.clerk_user_id === args[0])) {
              const id = Math.max(0, ...users.map((u) => u.id)) + 1;
              users.push({ id, clerk_user_id: args[0] as string, is_admin: 0 });
            }
            return { meta: { changes: 1 } };
          }
          throw new Error(`unexpected run(): ${sql}`);
        },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, users, profiles, writes };
}

const OWNER = { id: 1, clerk_user_id: "user_owner", is_admin: 1 };

describe("parseAllowList", () => {
  it("splits, trims and drops empties", () => {
    expect([...parseAllowList(" user_a, ,user_b ,")]).toEqual(["user_a", "user_b"]);
    expect(parseAllowList(undefined).size).toBe(0);
    expect(parseAllowList("").size).toBe(0);
  });
});

describe("resolveProfile", () => {
  it("maps the legacy token to the owner profile as admin without touching the DB", async () => {
    const m = mockDb();
    const r = await resolveProfile({ DB: m.db }, { via: "token" });
    expect(r).toEqual({ profileId: 1, userId: null, isAdmin: true });
    expect(m.writes).toEqual([]);
  });

  it("maps a known Clerk user to their profile and admin flag", async () => {
    const m = mockDb({ users: [OWNER], profiles: [{ id: 1, user_id: 1 }] });
    const r = await resolveProfile({ DB: m.db }, { via: "clerk", userId: "user_owner" });
    expect(r).toEqual({ profileId: 1, userId: 1, isAdmin: true });
  });

  it("known non-admin user is not admin and keeps their own profile", async () => {
    const m = mockDb({
      users: [OWNER, { id: 2, clerk_user_id: "user_friend", is_admin: 0 }],
      profiles: [{ id: 1, user_id: 1 }, { id: 7, user_id: 2 }],
    });
    const r = await resolveProfile({ DB: m.db }, { via: "clerk", userId: "user_friend" });
    expect(r).toEqual({ profileId: 7, userId: 2, isAdmin: false });
  });

  it("denies an unknown Clerk user that is not allow-listed, with no writes", async () => {
    const m = mockDb({ users: [OWNER], profiles: [{ id: 1, user_id: 1 }] });
    const r = await resolveProfile(
      { DB: m.db, ALLOWED_CLERK_USER_IDS: "user_someone_else" },
      { via: "clerk", userId: "user_stranger" }
    );
    expect(r).toBeNull();
    expect(m.writes).toEqual([]);
  });

  it("denies everyone unknown when the allow-list is empty", async () => {
    const m = mockDb();
    expect(await resolveProfile({ DB: m.db, ALLOWED_CLERK_USER_IDS: "" }, { via: "clerk", userId: "user_x" })).toBeNull();
  });

  it("auto-provisions an allow-listed user as non-admin with a fresh profile", async () => {
    const m = mockDb({ users: [OWNER], profiles: [{ id: 1, user_id: 1 }] });
    const env = { DB: m.db, ALLOWED_CLERK_USER_IDS: "user_a, user_new" };
    const r = await resolveProfile(env, { via: "clerk", userId: "user_new" });
    expect(r).toEqual({ profileId: 2, userId: 2, isAdmin: false });
    expect(m.writes).toEqual(["user", "profile"]);
    // second request reuses the rows
    const again = await resolveProfile(env, { via: "clerk", userId: "user_new" });
    expect(again).toEqual(r);
    expect(m.writes).toEqual(["user", "profile"]);
  });

  it("creates a profile for an existing user row that has none", async () => {
    const m = mockDb({ users: [OWNER] });
    const r = await resolveProfile({ DB: m.db }, { via: "clerk", userId: "user_owner" });
    expect(r).toEqual({ profileId: 1, userId: 1, isAdmin: true });
    expect(m.writes).toEqual(["profile"]);
  });

  it("denies an empty Clerk subject", async () => {
    const m = mockDb();
    expect(await resolveProfile({ DB: m.db, ALLOWED_CLERK_USER_IDS: "" }, { via: "clerk", userId: "" })).toBeNull();
  });
});

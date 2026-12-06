import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { DEFAULT_PROFILE } from "../src/ai.js";
import {
  LIMITS,
  loadProfileConfig,
  mergeIntoStoredJson,
  mergeProfileConfig,
  resolveProfile,
  skipLevels,
  validateProfileInput,
} from "../src/profile.js";
function fakeDb(row: { config_json: string } | null | "throw") {
  return {
    prepare: () => ({
      bind: () => ({
        first: async () => {
          if (row === "throw") throw new Error("no such table");
          return row;
        },
      }),
    }),
  } as unknown as D1Database;
}

describe("mergeProfileConfig", () => {
  it("falls back to defaults for empty / invalid JSON", () => {
    expect(mergeProfileConfig("{}")).toEqual(DEFAULT_PROFILE);
    expect(mergeProfileConfig("not json")).toEqual(DEFAULT_PROFILE);
    expect(mergeProfileConfig("[1,2]")).toEqual(DEFAULT_PROFILE);
    expect(mergeProfileConfig(null)).toEqual(DEFAULT_PROFILE);
  });

  it("overrides only valid fields", () => {
    const cfg = mergeProfileConfig(
      JSON.stringify({ query: "  backend  ", roles: ["go", 3], tiers: ["a", "C"], cv_facts_ref: "x" })
    );
    expect(cfg.query).toBe("backend");
    expect(cfg.roles).toEqual(DEFAULT_PROFILE.roles); // invalid list -> default
    expect(cfg.tiers).toEqual(["A", "C"]);
    expect(cfg.levels).toEqual(DEFAULT_PROFILE.levels);
    expect(cfg).not.toHaveProperty("cv_facts_ref");
  });

  it("rejects bad tiers and over-long values", () => {
    const cfg = mergeProfileConfig({ tiers: ["D"], query: "x".repeat(LIMITS.queryMax + 1) });
    expect(cfg.tiers).toEqual(DEFAULT_PROFILE.tiers);
    expect(cfg.query).toBe(DEFAULT_PROFILE.query);
    expect(mergeProfileConfig({ tiers: [] }).tiers).toEqual(DEFAULT_PROFILE.tiers);
  });

  it("does not share array references with DEFAULT_PROFILE mutations", () => {
    const cfg = mergeProfileConfig("{}");
    expect(cfg).not.toBe(DEFAULT_PROFILE);
  });
});

describe("validateProfileInput", () => {
  it("accepts a full valid config, trimming and de-duplicating", () => {
    const r = validateProfileInput({
      query: " q ",
      roles: [" a ", "a", "", "b"],
      levels: [],
      exclude_levels: ["senior"],
      tiers: ["B", "A", "B"],
      dealbreakers: ["x"],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.config).toEqual({
        query: "q",
        roles: ["a", "b"],
        levels: [],
        exclude_levels: ["senior"],
        tiers: ["A", "B"],
        dealbreakers: ["x"],
      });
    }
  });

  it("merges partial input over the base", () => {
    const r = validateProfileInput({ roles: ["data"] });
    expect(r.ok && r.config).toEqual({ ...DEFAULT_PROFILE, roles: ["data"] });
  });

  it("rejects non-objects and bad fields with errors", () => {
    expect(validateProfileInput(null).ok).toBe(false);
    expect(validateProfileInput([]).ok).toBe(false);
    const r = validateProfileInput({
      query: "",
      roles: "payments",
      levels: ["x".repeat(LIMITS.itemMax + 1)],
      dealbreakers: Array.from({ length: LIMITS.listMax + 1 }, (_, i) => `d${i}`),
      tiers: ["Z"],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toHaveLength(5);
  });

  it("rejects empty tiers", () => {
    expect(validateProfileInput({ tiers: [] }).ok).toBe(false);
  });
});

describe("skipLevels", () => {
  it("maps default exclude_levels to the senior bucket", () => {
    expect(skipLevels(DEFAULT_PROFILE)).toEqual(["senior"]);
  });
  it("maps explicit buckets and ignores unknown words", () => {
    expect(skipLevels({ ...DEFAULT_PROFILE, exclude_levels: ["Junior", "mid-level", "foo", "staff"] }).sort()).toEqual([
      "junior",
      "mid",
      "senior",
    ]);
    expect(skipLevels({ ...DEFAULT_PROFILE, exclude_levels: [] })).toEqual([]);
  });
});

describe("loadProfileConfig", () => {
  it("returns defaults when there is no row or the query fails", async () => {
    expect(await loadProfileConfig(fakeDb(null), 1)).toEqual(DEFAULT_PROFILE);
    expect(await loadProfileConfig(fakeDb("throw"), 1)).toEqual(DEFAULT_PROFILE);
  });
  it("merges a stored row", async () => {
    const cfg = await loadProfileConfig(fakeDb({ config_json: JSON.stringify({ tiers: ["A"] }) }), 1);
    expect(cfg).toEqual({ ...DEFAULT_PROFILE, tiers: ["A"] });
  });
});

describe("mergeIntoStoredJson", () => {
  it("keeps unrelated keys and overwrites profile fields", () => {
    const out = JSON.parse(mergeIntoStoredJson(JSON.stringify({ cv_facts_ref: "r", query: "old" }), DEFAULT_PROFILE));
    expect(out.cv_facts_ref).toBe("r");
    expect(out.query).toBe(DEFAULT_PROFILE.query);
  });
  it("replaces unparseable JSON", () => {
    expect(JSON.parse(mergeIntoStoredJson("{bad", DEFAULT_PROFILE))).toEqual(DEFAULT_PROFILE);
  });
});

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
          if (sql.startsWith("SELECT id FROM profiles WHERE user_id = ?")) {
            const p = profiles.filter((x) => x.user_id === args[0]).sort((a, b) => a.id - b.id)[0];
            return (p ? { id: p.id } : null) as T;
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
          if (sql.startsWith("INSERT INTO profiles")) {
            if (!profiles.some((p) => p.user_id === args[0])) {
              writes.push("profile");
              const id = Math.max(0, ...profiles.map((p) => p.id)) + 1;
              profiles.push({ id, user_id: args[0] as number });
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

  it("auto-provisions any unknown Clerk user as non-admin with a fresh profile (open registration)", async () => {
    const m = mockDb({ users: [OWNER], profiles: [{ id: 1, user_id: 1 }] });
    const r = await resolveProfile({ DB: m.db }, { via: "clerk", userId: "user_stranger" });
    expect(r).toEqual({ profileId: 2, userId: 2, isAdmin: false });
    expect(m.writes).toEqual(["user", "profile"]);
    // second request reuses the rows
    const again = await resolveProfile({ DB: m.db }, { via: "clerk", userId: "user_stranger" });
    expect(again).toEqual(r);
    expect(m.writes).toEqual(["user", "profile"]);
  });

  it("auto-provisions even with no existing users at all", async () => {
    const m = mockDb();
    const r = await resolveProfile({ DB: m.db }, { via: "clerk", userId: "user_x" });
    expect(r).toEqual({ profileId: 1, userId: 1, isAdmin: false });
  });

  it("creates a profile for an existing user row that has none", async () => {
    const m = mockDb({ users: [OWNER] });
    const r = await resolveProfile({ DB: m.db }, { via: "clerk", userId: "user_owner" });
    expect(r).toEqual({ profileId: 1, userId: 1, isAdmin: true });
    expect(m.writes).toEqual(["profile"]);
  });

  it("creates one profile when a new user's first requests arrive in parallel", async () => {
    // The UI loads /applications, /jobs and /drafts at once right after the
    // first sign-in; each request runs resolveProfile concurrently.
    const fake = FakeD1.withSchema();
    const env = { DB: fake as unknown as D1Database };
    const auth = { via: "clerk" as const, userId: "user_new" };
    const rs = await Promise.all([resolveProfile(env, auth), resolveProfile(env, auth), resolveProfile(env, auth)]);
    const rows = fake.sqlite
      .prepare("SELECT p.id, p.user_id FROM profiles p JOIN users u ON u.id = p.user_id WHERE u.clerk_user_id = 'user_new'")
      .all() as { id: number; user_id: number }[];
    expect(rows).toHaveLength(1);
    for (const r of rs) expect(r).toEqual({ profileId: rows[0].id, userId: rows[0].user_id, isAdmin: false });
  });

  it("denies an empty Clerk subject", async () => {
    const m = mockDb();
    expect(await resolveProfile({ DB: m.db }, { via: "clerk", userId: "" })).toBeNull();
  });
});

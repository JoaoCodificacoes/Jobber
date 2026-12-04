import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE } from "../src/ai.js";
import {
  LIMITS,
  loadProfileConfig,
  mergeIntoStoredJson,
  mergeProfileConfig,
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

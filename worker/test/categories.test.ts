import { describe, it, expect } from "vitest";
import { classifyCategories, CATEGORIES_VERSION } from "../src/categories.js";
import { persistJob } from "../src/jobs.js";

describe("categories versioning", () => {
  it("returns [] for no match and has a positive version", () => {
    expect(classifyCategories("Receptionist", "Acme")).toEqual([]);
    expect(CATEGORIES_VERSION).toBeGreaterThanOrEqual(1);
  });

  it("persistJob writes current version on insert and update", async () => {
    const calls: { sql: string; args: unknown[] }[] = [];
    const mk = (first: unknown) => ({
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            calls.push({ sql, args });
            return { first: async () => first, run: async () => ({}) };
          },
        };
      },
    });
    const job: any = { board: "b:x", jobId: "1", url: "u", title: "t", country: "PT", city: "L", tier: "A", level: null, categories: [], repostHash: "h" };
    await persistJob(mk(null) as any, job, 1, { seen: 0, newCount: 0, updated: 0 });
    await persistJob(mk({ repost_hash: "h" }) as any, job, 1, { seen: 0, newCount: 0, updated: 0 });
    const writes = calls.filter((c) => /^\s*(INSERT|UPDATE)/.test(c.sql));
    expect(writes).toHaveLength(2);
    for (const w of writes) {
      expect(w.sql).toContain("categories_version");
      expect(w.args).toContain(CATEGORIES_VERSION);
    }
  });
});

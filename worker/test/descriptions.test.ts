import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import {
  DESCRIPTION_MAX_CHARS,
  getOrFetchDescription,
  loadDescription,
  saveDescriptions,
} from "../src/descriptions.js";

// node:sqlite via require so the bundler doesn't try to resolve it.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown };
  };
};

// Minimal D1 shim: prepare/bind/first/run/batch, backed by in-memory SQLite.
function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    readFileSync(new URL("../../schema/migrations/2026120400_job_descriptions.sql", import.meta.url), "utf8")
  );
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...a: unknown[]) { args = a; return stmt; },
      async first<T>() { return (sqlite.prepare(sql).get(...args) as T) ?? null; },
      async run() { sqlite.prepare(sql).run(...args); return { success: true }; },
    };
    return stmt;
  };
  const db = {
    prepare,
    async batch(stmts: { run(): Promise<unknown> }[]) {
      for (const s of stmts) await s.run();
      return [];
    },
  };
  return { db: db as unknown as D1Database, sqlite };
}

describe("job_descriptions storage", () => {
  it("saves, caps at 8000 chars and loads by (board, job_id)", async () => {
    const { db } = makeDb();
    const long = "x".repeat(DESCRIPTION_MAX_CHARS + 500);
    const n = await saveDescriptions(db, [
      { board: "ashby:acme", jobId: "1", text: long, source: "ashby:list" },
      { board: "ashby:acme", jobId: "2", text: "   ", source: "ashby:list" },
    ], 100);
    expect(n).toBe(1);
    expect((await loadDescription(db, "ashby:acme", "1"))?.length).toBe(DESCRIPTION_MAX_CHARS);
    expect(await loadDescription(db, "ashby:acme", "2")).toBeUndefined();
  });

  it("updates changed text but keeps fetched_at for unchanged text", async () => {
    const { db, sqlite } = makeDb();
    const row = { board: "lever:acme", jobId: "j", text: "v1", source: "lever:list" };
    await saveDescriptions(db, [row], 100);
    await saveDescriptions(db, [row], 200);
    const at = () => (sqlite.prepare("SELECT fetched_at, text FROM job_descriptions").get() as { fetched_at: number; text: string });
    expect(at()).toEqual({ fetched_at: 100, text: "v1" });
    await saveDescriptions(db, [{ ...row, text: "v2" }], 300);
    expect(at()).toEqual({ fetched_at: 300, text: "v2" });
  });
});

describe("getOrFetchDescription", () => {
  it("returns the stored description without fetching", async () => {
    const { db } = makeDb();
    await saveDescriptions(db, [{ board: "greenhouse:acme", jobId: "7", text: "stored", source: "greenhouse:job-page" }]);
    const fetcher = vi.fn();
    expect(await getOrFetchDescription(db, "greenhouse:acme", "7", fetcher)).toBe("stored");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fetches Greenhouse on demand and stores the result", async () => {
    const { db } = makeDb();
    const fetcher = vi.fn(async () => "fresh posting");
    expect(await getOrFetchDescription(db, "greenhouse:acme", "8", fetcher)).toBe("fresh posting");
    expect(fetcher).toHaveBeenCalledWith("acme", "8");
    expect(await loadDescription(db, "greenhouse:acme", "8")).toBe("fresh posting");
  });

  it("does not fetch for other boards and swallows fetch errors", async () => {
    const { db } = makeDb();
    const fetcher = vi.fn(async () => { throw new Error("blocked"); });
    expect(await getOrFetchDescription(db, "ashby:acme", "9", fetcher)).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await getOrFetchDescription(db, "greenhouse:acme", "9", fetcher)).toBeUndefined();
  });
});

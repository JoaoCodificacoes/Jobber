import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { persistJobs } from "../src/jobs.js";
import type { NormalizedJob } from "../src/types.js";

// node:sqlite via require so the bundler leaves the builtin alone.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");

// Minimal D1 fake backed by an in-memory SQLite DB, counting round-trips.
class FakeStmt {
  args: unknown[] = [];
  constructor(private d: FakeD1, public sql: string) {}
  bind(...args: unknown[]) {
    const s = new FakeStmt(this.d, this.sql);
    s.args = args;
    return s;
  }
  exec(): { results: unknown[] } {
    const st = this.d.sqlite.prepare(this.sql);
    if (/^\s*select/i.test(this.sql)) return { results: st.all(...this.args) };
    st.run(...this.args);
    return { results: [] };
  }
  async all() { this.d.calls++; return { results: this.exec().results, success: true }; }
  async first() { this.d.calls++; return this.exec().results[0] ?? null; }
  async run() { this.d.calls++; this.exec(); return { success: true }; }
}

class FakeD1 {
  sqlite = new DatabaseSync(":memory:");
  calls = 0;
  maxParams = 0;
  constructor() {
    this.sqlite.exec(readFileSync(new URL("../../schema/schema.sql", import.meta.url), "utf8"));
  }
  prepare(sql: string) { return new FakeStmt(this, sql); }
  async batch(stmts: FakeStmt[]) {
    this.calls++;
    this.sqlite.exec("BEGIN");
    try {
      const out = stmts.map((s) => {
        this.maxParams = Math.max(this.maxParams, s.args.length);
        return { results: s.exec().results, success: true };
      });
      this.sqlite.exec("COMMIT");
      return out;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
  rows() { return this.sqlite.prepare("SELECT * FROM jobs ORDER BY job_id").all() as any[]; }
}

function job(id: string, over: Partial<NormalizedJob> = {}): NormalizedJob {
  return {
    board: "amazon:amazon", jobId: id, title: `Engineer ${id}`, locationText: "Dublin",
    country: "IE", city: "Dublin", tier: "A", level: "mid", categories: ["Engineering"],
    url: `https://x/${id}`, repostHash: `h-${id}`, ...over,
  };
}

describe("persistJobs", () => {
  let d1: FakeD1;
  const db = () => d1 as unknown as D1Database;
  beforeEach(() => { d1 = new FakeD1(); });

  it("inserts new jobs and reports them", async () => {
    const r = await persistJobs(db(), [job("1"), job("2")], 100);
    expect(r).toMatchObject({ seen: 2, newCount: 2, updated: 0 });
    expect(r.newJobs.map((j) => j.jobId)).toEqual(["1", "2"]);
    const rows = d1.rows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ first_seen: 100, last_seen: 100, categories: '["Engineering"]', tier: "A" });
  });

  it("counts hash changes, updates fields, keeps first_seen, bumps last_seen for unchanged", async () => {
    await persistJobs(db(), [job("1"), job("2"), job("3")], 100);
    const r = await persistJobs(db(), [
      job("1"),
      job("2", { repostHash: "h-2b", title: "New title", categories: ["AI"] }),
      job("3", { url: "https://x/3-new" }), // content change, same hash
      job("4"),
    ], 200);
    expect(r).toMatchObject({ seen: 4, newCount: 1, updated: 1 });
    expect(r.newJobs.map((j) => j.jobId)).toEqual(["4"]);
    const byId = Object.fromEntries(d1.rows().map((x) => [x.job_id, x]));
    expect(byId["1"]).toMatchObject({ first_seen: 100, last_seen: 200, repost_hash: "h-1" });
    expect(byId["2"]).toMatchObject({ first_seen: 100, last_seen: 200, repost_hash: "h-2b", title: "New title", categories: '["AI"]' });
    expect(byId["3"]).toMatchObject({ first_seen: 100, last_seen: 200, url: "https://x/3-new" });
    expect(byId["4"]).toMatchObject({ first_seen: 200, last_seen: 200 });
  });

  it("only touches rows on its own board", async () => {
    await persistJobs(db(), [job("1"), job("1", { board: "other:x" })], 100);
    await persistJobs(db(), [job("1")], 200);
    const rows = d1.sqlite.prepare("SELECT board, last_seen FROM jobs ORDER BY board").all();
    expect(rows).toEqual([{ board: "amazon:amazon", last_seen: 200 }, { board: "other:x", last_seen: 100 }]);
  });

  it("handles duplicate job ids within one run like sequential upserts", async () => {
    const r = await persistJobs(db(), [job("1"), job("1", { repostHash: "h-1b" })], 100);
    expect(r).toMatchObject({ seen: 2, newCount: 1, updated: 1 });
    expect(d1.rows()).toHaveLength(1);
    expect(d1.rows()[0].repost_hash).toBe("h-1b");
  });

  it("uses a handful of round-trips for ~500 jobs and stays under D1's 100-param limit", async () => {
    const many = Array.from({ length: 500 }, (_, i) => job(String(i)));
    await persistJobs(db(), many, 100);
    expect(d1.calls).toBeLessThanOrEqual(1 + Math.ceil(500 / 50));
    d1.calls = 0;
    const r = await persistJobs(db(), many, 200);
    expect(r).toMatchObject({ seen: 500, newCount: 0, updated: 0 });
    // 1 SELECT + 1 batch holding ceil(500/90)=6 last_seen updates
    expect(d1.calls).toBe(2);
    expect(d1.maxParams).toBeLessThanOrEqual(100);
    expect(d1.rows().every((x) => x.last_seen === 200)).toBe(true);
  });

  it("does nothing for an empty list", async () => {
    const r = await persistJobs(db(), [], 100);
    expect(r).toMatchObject({ seen: 0, newCount: 0, updated: 0, newJobs: [] });
    expect(d1.calls).toBe(0);
  });
});

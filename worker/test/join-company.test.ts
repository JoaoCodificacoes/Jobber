import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { JOIN_COMPANY } from "../src/sql.js";

const schema = readFileSync(fileURLToPath(new URL("../../schema/schema.sql", import.meta.url)), "utf8");

// Shapes of the listing queries in src/index.ts that use JOIN_COMPANY.
const QUERIES: Record<string, string> = {
  byHash: `SELECT j.title, c.name FROM jobs j ${JOIN_COMPANY} WHERE j.repost_hash = 'h1'`,
  applications: `SELECT j.title, c.name FROM applications a JOIN jobs j ON j.repost_hash = a.job_hash ${JOIN_COMPANY} WHERE a.profile_id = 1 ORDER BY a.updated_at DESC LIMIT 50`,
  drafts: `SELECT j.title, c.name FROM drafts d JOIN jobs j ON j.repost_hash = d.job_hash ${JOIN_COMPANY} WHERE d.profile_id = 1 ORDER BY d.created_at DESC LIMIT 50`,
  jobsList: `SELECT j.title, c.name, s.fit FROM jobs j ${JOIN_COMPANY}
             LEFT JOIN scores s ON s.job_hash = j.repost_hash AND s.profile_id = 1
             LEFT JOIN applications a ON a.job_hash = j.repost_hash AND a.profile_id = 1
             WHERE j.first_seen > 0 ORDER BY s.fit DESC NULLS LAST, j.first_seen DESC LIMIT 300`,
  backfill: `SELECT j.board, c.name FROM jobs j ${JOIN_COMPANY} WHERE j.categories = '[]' LIMIT 40`,
};

function seed(analyze: boolean): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  const ic = db.prepare("INSERT INTO companies (name, board_type, slug) VALUES (?, ?, ?)");
  for (let i = 0; i < 300; i++) ic.run(`Co${i}`, i % 2 ? "greenhouse" : "lever", `s${i}`);
  const ij = db.prepare(
    "INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url, tier, title) VALUES (?, ?, ?, ?, ?, ?, 'A', ?)"
  );
  for (let i = 0; i < 3000; i++) {
    const c = i % 300;
    ij.run(`${c % 2 ? "greenhouse" : "lever"}:s${c}`, `j${i}`, i, i, `h${i}`, `u${i}`, `T${i}`);
  }
  const ia = db.prepare("INSERT INTO applications (profile_id, job_hash, updated_at) VALUES (1, ?, ?)");
  for (let i = 0; i < 40; i++) ia.run(`h${i}`, i);
  if (analyze) db.exec("ANALYZE");
  return db;
}

function plan(db: DatabaseSync, sql: string): string[] {
  return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => String((r as { detail: string }).detail));
}

describe("JOIN_COMPANY", () => {
  for (const analyze of [false, true]) {
    for (const [name, sql] of Object.entries(QUERIES)) {
      it(`${name} never scans companies per job row (ANALYZE=${analyze})`, () => {
        const steps = plan(seed(analyze), sql);
        // Either companies is looked up via idx_companies_board, or it is the
        // outer loop driving jobs' (board, job_id) primary key. Never a bare
        // nested SCAN of companies after jobs.
        const cIdx = steps.findIndex((s) => /^(SCAN|SEARCH) c\b/.test(s));
        const jIdx = steps.findIndex((s) => /^(SCAN|SEARCH) j\b/.test(s));
        expect(cIdx, steps.join("\n")).toBeGreaterThanOrEqual(0);
        if (cIdx > jIdx) expect(steps[cIdx], steps.join("\n")).toMatch(/SEARCH c USING INDEX idx_companies_board/);
      });
    }
  }

  it("uses the expression index when jobs drives the join", () => {
    const steps = plan(seed(false), QUERIES.byHash);
    expect(steps.join("\n")).toMatch(/SEARCH c USING INDEX idx_companies_board \(<expr>=\?\)/);
  });

  it("still matches the right company", () => {
    const db = seed(false);
    const row = db.prepare(QUERIES.byHash).get() as { title: string; name: string };
    expect(row).toEqual({ title: "T1", name: "Co1" });
    const n = db.prepare(`SELECT COUNT(*) AS n FROM jobs j ${JOIN_COMPANY}`).get() as { n: number };
    expect(n.n).toBe(3000);
  });
});

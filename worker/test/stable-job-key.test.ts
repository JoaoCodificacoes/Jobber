import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { persistJob, resolveJobKey } from "../src/jobs.js";
import type { NormalizedJob } from "../src/types.js";

const root = fileURLToPath(new URL("../../schema/", import.meta.url));
const schemaSql = readFileSync(root + "schema.sql", "utf8");
const migrationSql = readFileSync(root + "migrations/2026120400_stable_job_key.sql", "utf8");

// Minimal D1Database shim over node:sqlite (only what jobs.ts uses).
function d1(db: DatabaseSync): D1Database {
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...a: unknown[]) { args = a; return stmt; },
      async first<T>() { return (db.prepare(sql).get(...(args as never[])) ?? null) as T | null; },
      async all<T>() { return { results: db.prepare(sql).all(...(args as never[])) as T[] }; },
      async run() { db.prepare(sql).run(...(args as never[])); return { success: true }; },
    };
    return stmt;
  };
  return { prepare } as unknown as D1Database;
}

function job(over: Partial<NormalizedJob>): NormalizedJob {
  return {
    board: "greenhouse:acme", jobId: "1", title: "Backend Engineer", locationText: "Berlin",
    country: "DE", city: "Berlin", tier: "A", level: "mid", categories: [],
    url: "https://example.com/1", repostHash: "h1", ...over,
  };
}

// The pre-migration (main) shape of the tables this migration touches.
const OLD_SCHEMA = `
CREATE TABLE jobs (board TEXT NOT NULL, job_id TEXT NOT NULL, first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL, repost_hash TEXT NOT NULL, url TEXT NOT NULL, country TEXT, city TEXT,
  tier TEXT NOT NULL, level TEXT, categories TEXT NOT NULL DEFAULT '[]', title TEXT NOT NULL, raw_ref TEXT,
  PRIMARY KEY (board, job_id));
CREATE INDEX idx_jobs_hash ON jobs(repost_hash);
CREATE TABLE drafts (id INTEGER PRIMARY KEY, profile_id INTEGER NOT NULL, job_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'drafted', html TEXT NOT NULL, pdf_r2_key TEXT, answers_json TEXT,
  created_at INTEGER NOT NULL);
CREATE TABLE applications (id INTEGER PRIMARY KEY, profile_id INTEGER NOT NULL, job_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'interested', notes TEXT, applied_at INTEGER, updated_at INTEGER NOT NULL,
  UNIQUE (profile_id, job_hash));
CREATE TABLE application_events (id INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id), status TEXT NOT NULL, at INTEGER NOT NULL);
`;

describe("stable job key", () => {
  it("schema.sql creates jobs.uid and keeps it across repost_hash changes", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON;" + schemaSql);
    const db = d1(raw);
    const r = { seen: 0, newCount: 0, updated: 0 };
    await persistJob(db, job({}), 100, r);
    const before = await resolveJobKey(db, "h1");
    expect(before).toEqual({ uid: "greenhouse:acme|1", repost_hash: "h1" });

    raw.prepare(
      "INSERT INTO applications (profile_id, job_uid, job_hash, status, updated_at) VALUES (1, ?, ?, 'applied', 1)"
    ).run(before!.uid, before!.repost_hash);

    // Title change -> new repost_hash; the application must still join.
    await persistJob(db, job({ title: "Senior Backend Engineer", repostHash: "h2" }), 200, r);
    const rows = raw.prepare(
      "SELECT a.status, j.title FROM applications a JOIN jobs j ON j.uid = a.job_uid"
    ).all();
    expect(rows).toEqual([{ status: "applied", title: "Senior Backend Engineer" }]);
    expect(await resolveJobKey(db, "greenhouse:acme|1")).toEqual({ uid: "greenhouse:acme|1", repost_hash: "h2" });
    expect(await resolveJobKey(db, "h1")).toBeNull();
  });

  it("identical postings sharing a hash get distinct keys and no duplicated joins", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(schemaSql);
    const db = d1(raw);
    const r = { seen: 0, newCount: 0, updated: 0 };
    await persistJob(db, job({ jobId: "1" }), 100, r);
    await persistJob(db, job({ jobId: "2" }), 150, r);
    raw.prepare(
      "INSERT INTO applications (profile_id, job_uid, job_hash, status, updated_at) VALUES (1, 'greenhouse:acme|1', 'h1', 'applied', 1)"
    ).run();
    raw.prepare(
      "INSERT INTO applications (profile_id, job_uid, job_hash, status, updated_at) VALUES (1, 'greenhouse:acme|2', 'h1', 'interested', 1)"
    ).run();
    const rows = raw.prepare(
      `SELECT j.uid, a.status FROM jobs j LEFT JOIN applications a ON a.job_uid = j.uid AND a.profile_id = 1 ORDER BY j.uid`
    ).all();
    expect(rows).toEqual([
      { uid: "greenhouse:acme|1", status: "applied" },
      { uid: "greenhouse:acme|2", status: "interested" },
    ]);
    // legacy hash lookup picks the most recently seen posting
    expect((await resolveJobKey(db, "h1"))!.uid).toBe("greenhouse:acme|2");
    // uid is unique
    expect(() => raw.exec("INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url, tier, title) VALUES ('greenhouse:acme','1',1,1,'x','u','A','t')")).toThrow();
  });

  it("migration backfills job_uid and preserves events with foreign keys on", () => {
    for (const inTx of [false, true]) {
      const raw = new DatabaseSync(":memory:");
      raw.exec("PRAGMA foreign_keys = ON;" + OLD_SCHEMA);
      raw.exec(`
        INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url, tier, title) VALUES
          ('greenhouse:acme', '1', 1, 10, 'hA', 'u1', 'A', 'Eng'),
          ('greenhouse:acme', '2', 1, 20, 'hA', 'u2', 'A', 'Eng'),
          ('lever:foo', '9', 1, 5, 'hB', 'u9', 'B', 'PM');
        INSERT INTO applications (id, profile_id, job_hash, status, updated_at) VALUES
          (1, 1, 'hA', 'applied', 1), (2, 1, 'hB', 'interested', 1), (3, 1, 'gone', 'offer', 1);
        INSERT INTO application_events (id, application_id, status, at) VALUES
          (1, 1, 'interested', 1), (2, 1, 'applied', 2), (3, 3, 'offer', 3);
        INSERT INTO drafts (id, profile_id, job_hash, html, created_at) VALUES
          (1, 1, 'hB', '<p>', 1), (2, 1, 'gone', '<p>', 1);
      `);
      raw.exec(inTx ? `BEGIN;${migrationSql}COMMIT;` : migrationSql);

      expect(raw.prepare("SELECT id, job_uid, job_hash, status FROM applications ORDER BY id").all()).toEqual([
        { id: 1, job_uid: "greenhouse:acme|2", job_hash: "hA", status: "applied" },
        { id: 2, job_uid: "lever:foo|9", job_hash: "hB", status: "interested" },
        { id: 3, job_uid: null, job_hash: "gone", status: "offer" },
      ]);
      expect(raw.prepare("SELECT COUNT(*) AS n FROM application_events").get()).toEqual({ n: 3 });
      expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(raw.prepare("SELECT id, job_uid FROM drafts ORDER BY id").all()).toEqual([
        { id: 1, job_uid: "lever:foo|9" },
        { id: 2, job_uid: null },
      ]);
      // New unique key enforced; old (profile_id, job_hash) uniqueness gone.
      raw.exec("INSERT INTO applications (profile_id, job_uid, job_hash, status, updated_at) VALUES (1, 'greenhouse:acme|1', 'hA', 'interested', 1)");
      expect(() => raw.exec("INSERT INTO applications (profile_id, job_uid, job_hash, status, updated_at) VALUES (1, 'greenhouse:acme|1', 'hA', 'interested', 1)")).toThrow();
      // Migrated DB matches schema.sql (re-applying it is a no-op).
      raw.exec(schemaSql);
      expect(raw.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%_bak' OR name LIKE '%_new'").all()).toEqual([]);
    }
  });
});

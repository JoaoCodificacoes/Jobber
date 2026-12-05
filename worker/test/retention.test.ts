import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { pruneOld } from "../src/retention.js";

function d1(db: Database.Database): any {
  return {
    prepare(sql: string) {
      return {
        bind: (...a: unknown[]) => ({
          run: async () => ({ meta: { changes: db.prepare(sql).run(...a).changes } }),
        }),
      };
    },
  };
}

const NOW = 1_800_000_000;
const D = 86400;
const schema = () => readFileSync(new URL("../../schema/schema.sql", import.meta.url), "utf8");

describe("pruneOld", () => {
  it("prunes per policy and keeps watermark rows", async () => {
    const db = new Database(":memory:");
    db.exec(schema());
    db.prepare("INSERT INTO runs (started_at, kind) VALUES (?, 'cron')").run(NOW - 100 * D);
    db.prepare("INSERT INTO runs (started_at, kind) VALUES (?, 'digest')").run(NOW - 99 * D); // latest digest run: kept
    db.prepare("INSERT INTO runs (started_at, kind) VALUES (?, 'digest')").run(NOW - 120 * D);
    db.prepare("INSERT INTO runs (started_at, kind) VALUES (?, 'cron')").run(NOW - 1 * D);
    for (const age of [200, 100, 95, 1]) {
      db.prepare("INSERT INTO digests (created_at, since, markdown) VALUES (?,0,'x')").run(NOW - age * D);
    }
    for (let i = 0; i < 5; i++) {
      db.prepare("INSERT INTO drafts (profile_id, job_uid, job_hash, html, created_at) VALUES (1,'j:a','a','h',?)").run(NOW - i * 10);
    }
    db.prepare("INSERT INTO drafts (profile_id, job_uid, job_hash, html, created_at) VALUES (1,'j:b','b','h',?)").run(NOW);
    db.prepare("INSERT INTO drafts (profile_id, job_uid, job_hash, html, created_at) VALUES (2,'j:a','a','h',?)").run(NOW);

    const env: any = { DB: d1(db) };
    expect(await pruneOld(env, NOW)).toEqual({ runs: 2, digests: 3, drafts: 2 });
    expect(db.prepare("SELECT count(*) n FROM runs").get()).toEqual({ n: 2 });
    expect(db.prepare("SELECT count(*) n FROM digests").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT count(*) n FROM drafts WHERE profile_id=1 AND job_uid='j:a'").get()).toEqual({ n: 3 });
    expect(await pruneOld(env, NOW)).toEqual({ runs: 0, digests: 0, drafts: 0 });
  });

  it("keeps newest digest even if ancient", async () => {
    const db = new Database(":memory:");
    db.exec(schema());
    db.prepare("INSERT INTO digests (created_at, since, markdown) VALUES (?,0,'x')").run(NOW - 500 * D);
    await pruneOld({ DB: d1(db) } as any, NOW);
    expect(db.prepare("SELECT count(*) n FROM digests").get()).toEqual({ n: 1 });
  });
});

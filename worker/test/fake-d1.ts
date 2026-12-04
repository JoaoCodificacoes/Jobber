// Minimal D1Database stand-in backed by node:sqlite (in-memory), enough for
// prepare/bind/first/all/run/batch as used by the worker.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

type Row = Record<string, unknown>;

class FakeStatement {
  constructor(private db: DatabaseSync, readonly sql: string, readonly params: unknown[] = []) {}
  bind(...params: unknown[]): FakeStatement {
    return new FakeStatement(this.db, this.sql, params);
  }
  private exec(): { rows: Row[]; changes: number; lastRowId: number } {
    const stmt = this.db.prepare(this.sql);
    const params = this.params.map((p) => (typeof p === "boolean" ? Number(p) : p ?? null)) as never[];
    if (/^\s*(select|with)\b/i.test(this.sql) || /\breturning\b/i.test(this.sql)) {
      const rows = stmt.all(...params) as Row[];
      return { rows: rows.map((r) => ({ ...r })), changes: rows.length, lastRowId: 0 };
    }
    const info = stmt.run(...params);
    return { rows: [], changes: Number(info.changes), lastRowId: Number(info.lastInsertRowid) };
  }
  async first<T>(col?: string): Promise<T | null> {
    const row = this.exec().rows[0];
    if (!row) return null;
    return (col ? row[col] : row) as T;
  }
  async all<T>() {
    const r = this.exec();
    return { results: r.rows as T[], success: true, meta: { changes: r.changes, last_row_id: r.lastRowId } };
  }
  async run<T>() {
    return this.all<T>();
  }
  runSync() {
    return this.exec();
  }
}

export class FakeD1 {
  readonly sqlite: DatabaseSync;
  /** Optional hook to inject failures: throw from here to fail a statement. */
  onBatch?: (stmts: FakeStatement[]) => void;
  constructor() {
    this.sqlite = new DatabaseSync(":memory:");
  }
  static withSchema(): FakeD1 {
    const db = new FakeD1();
    const schema = readFileSync(new URL("../../schema/schema.sql", import.meta.url), "utf8");
    db.sqlite.exec(schema);
    return db;
  }
  prepare(sql: string): FakeStatement {
    return new FakeStatement(this.sqlite, sql);
  }
  // D1 batches run as a single transaction.
  async batch(stmts: FakeStatement[]) {
    this.onBatch?.(stmts);
    this.sqlite.exec("BEGIN");
    try {
      const out = stmts.map((s) => {
        const r = s.runSync();
        return { results: r.rows, success: true, meta: { changes: r.changes, last_row_id: r.lastRowId } };
      });
      this.sqlite.exec("COMMIT");
      return out;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

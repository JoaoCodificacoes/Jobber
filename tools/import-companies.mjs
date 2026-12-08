#!/usr/bin/env node
/**
 * import-companies.mjs — project companies.json into the D1 companies table.
 * companies.json is the source of truth (config.schema.md rule 1); D1 is a
 * projection. Upserts by (board_type, slug); rows no longer in the JSON are
 * deactivated (never deleted, so ids and job history survive).
 *
 * Usage (from worker/: `npm run import:companies -- <flag>`):
 *   (default)    print the SQL that would run
 *   --validate   check companies.json only (CI); exits non-zero on problems
 *   --apply      run the SQL against the remote D1 via wrangler
 *   --apply --local   run against the local dev D1 instead (wrangler dev state)
 */
import { readFile, writeFile, rm, mkdtemp } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DB_NAME = "jobber-pipeline";
const root = new URL("../", import.meta.url);
const boards = JSON.parse(await readFile(new URL("worker/src/boards.json", root), "utf8"));
const FETCHABLE = new Set(boards.fetchable);
const KNOWN = new Set([...boards.fetchable, ...boards.nonFetchable]);

const { companies } = JSON.parse(await readFile(new URL("companies.json", root), "utf8"));

const slugOf = (c) => c.slug || String(c.name).toLowerCase().replace(/[^a-z0-9]/g, "");

function validate() {
  const errors = [];
  if (!Array.isArray(companies)) return ["companies must be an array"];
  const names = new Set();
  const keys = new Set();
  companies.forEach((c, i) => {
    const id = `#${i} (${c?.name ?? "?"})`;
    if (!c || typeof c.name !== "string" || !c.name.trim()) return errors.push(`${id}: missing name`);
    if (typeof c.board_type !== "string") errors.push(`${id}: missing board_type`);
    else if (!KNOWN.has(c.board_type)) errors.push(`${id}: unknown board_type "${c.board_type}"`);
    if (c.active !== undefined && typeof c.active !== "boolean") errors.push(`${id}: active must be boolean`);
    const lname = c.name.trim().toLowerCase();
    if (names.has(lname)) errors.push(`${id}: duplicate name`);
    names.add(lname);
    const slug = slugOf(c);
    if (!slug) errors.push(`${id}: empty slug`);
    const key = `${c.board_type}:${slug}`;
    if (keys.has(key)) errors.push(`${id}: duplicate (board_type, slug) ${key}`);
    keys.add(key);
  });
  return errors;
}

const errors = validate();
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
if (process.argv.includes("--validate")) {
  console.log(`companies.json OK (${companies.length} companies)`);
  process.exit(0);
}

const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
const stmts = [];
const keyList = [];
for (const c of companies) {
  const slug = slugOf(c);
  // Only boards with a fetcher can be active; the JSON flag can further disable.
  const active = FETCHABLE.has(c.board_type) && c.active !== false ? 1 : 0;
  const config = JSON.stringify({
    notes: c.notes ?? null,
    needsVerify: c.needsVerify ?? null,
    ...(c.config ?? {}),
  });
  keyList.push(`(${q(c.board_type)}, ${q(slug)})`);
  stmts.push(
    `INSERT INTO companies (name, board_type, slug, config_json, active) VALUES (${q(c.name)}, ${q(c.board_type)}, ${q(slug)}, ${q(config)}, ${active}) ` +
      `ON CONFLICT(board_type, slug) DO UPDATE SET name = excluded.name, config_json = excluded.config_json, active = excluded.active;`
  );
}
stmts.push(`UPDATE companies SET active = 0 WHERE (board_type, slug) NOT IN (VALUES ${keyList.join(", ")});`);
const sql = stmts.join("\n") + "\n";

if (process.argv.includes("--apply")) {
  const local = process.argv.includes("--local");
  const dir = await mkdtemp(join(tmpdir(), "jobber-import-"));
  const file = join(dir, "companies.sql");
  await writeFile(file, sql);
  try {
    execFileSync("npx", ["wrangler", ...(process.env.WRANGLER_CONFIG ? ["--config", process.env.WRANGLER_CONFIG] : []), "d1", "execute", DB_NAME, ...(local ? ["--local"] : ["--remote"]), "--file", file], {
      cwd: fileURLToPath(new URL("worker/", root)),
      stdio: "inherit",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
} else {
  process.stdout.write(sql);
  console.error(`-- dry run: ${companies.length} companies; pass --apply to execute`);
}

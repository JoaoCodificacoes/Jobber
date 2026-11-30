#!/usr/bin/env node
/**
 * import-companies.mjs — project companies.json into the D1 companies table.
 * companies.json is the source of truth (config.schema.md rule 1); D1 is a
 * projection. Idempotent: deletes and re-inserts (jobs.board is a string key,
 * so job history survives re-imports).
 *
 * Usage: node tools/import-companies.mjs           # prints SQL batch to stdout
 *        node tools/import-companies.mjs --apply   # applies via cf CLI to prod D1
 */
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

const D1_ID = "1d2ff688-1d6f-4d89-ab07-0dc96a3257f6";
const FETCHABLE = new Set(["ashby", "greenhouse", "lever", "smartrecruiters", "workable", "workday", "atlassian", "json-api"]);

const { companies } = JSON.parse(await readFile(new URL("../companies.json", import.meta.url), "utf8"));

const statements = [{ sql: "DELETE FROM companies" }];
for (const c of companies) {
  const slug = c.slug || c.name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const active = FETCHABLE.has(c.board_type) ? 1 : 0;
  const config = JSON.stringify({
    notes: c.notes ?? null,
    needsVerify: c.needsVerify ?? null,
    ...(c.config ?? {}),
  });
  statements.push({
    sql: "INSERT INTO companies (name, board_type, slug, config_json, active) VALUES (?, ?, ?, ?, ?)",
    params: [c.name, c.board_type, slug, config, active],
  });
}

const batch = JSON.stringify(statements);
if (process.argv.includes("--apply")) {
  await writeFile("/tmp/d1-companies.json", batch);
  const out = execFileSync("bash", ["-lc",
    `cd /workspace && npx cf d1 query ${D1_ID} --batch @/tmp/d1-companies.json 2>&1 | grep -c '"changed_db": true'`]
  ).toString().trim();
  console.log(`applied: ${out} statements (of ${statements.length})`);
} else {
  console.log(batch);
}

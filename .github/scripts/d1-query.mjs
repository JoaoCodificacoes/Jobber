// Runs every statement in debug/query.sql against the remote D1 via the
// HTTP API and prints each result set (wrangler --file prints no rows).
import { readFileSync } from "node:fs";

const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID || "fc5a8e8e2638cc3800104d7a41b0fb00";
const DB = "1d2ff688-1d6f-4d89-ab07-0dc96a3257f6";
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
const sql = readFileSync("debug/query.sql", "utf8");
const statements = sql
  .split(";")
  .map((s) => s.replace(/--.*$/gm, "").trim())
  .filter(Boolean);

for (const stmt of statements) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${DB}/query`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ sql: stmt }),
    }
  );
  const body = await res.json();
  if (!body.success) {
    console.log(`\n=== ERROR ===\n${stmt}\n`, JSON.stringify(body.errors, null, 2));
    continue;
  }
  for (const r of body.result ?? []) {
    if (!r.results?.length) {
      console.log(`\n(${stmt.slice(0, 60)}...) -> no rows`);
      continue;
    }
    console.log(`\n=== ${stmt.replace(/\s+/g, " ").slice(0, 100)} ===`);
    console.log(JSON.stringify(r.results, null, 2));
  }
}

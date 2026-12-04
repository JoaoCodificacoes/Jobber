import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import boards from "../src/boards.json";

describe("boards.json", () => {
  it("matches the FETCHERS keys in index.ts", () => {
    const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    const start = src.indexOf("const FETCHERS");
    const block = src.slice(start, src.indexOf("};", start));
    const keys = [...block.matchAll(/^\s+"?([a-z-]+)"?: fetch/gm)].map((m) => m[1]);
    expect([...keys].sort()).toEqual([...boards.fetchable].sort());
  });

  it("companies.json passes the importer validation", () => {
    const script = new URL("../../tools/import-companies.mjs", import.meta.url).pathname;
    expect(execFileSync("node", [script, "--validate"]).toString()).toContain("OK");
  });
});

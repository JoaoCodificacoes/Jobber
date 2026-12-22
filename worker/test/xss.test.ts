import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { esc, safeUrl } from "../src/draft.js";
import { factsToDoc, renderDocHtml } from "../src/cv/doc.js";
import { esc as uiEsc, safeUrl as uiSafeUrl } from "../ui/src/lib/sanitize.js";

const EVIL = `https://x/" onmouseover="alert(1)`;

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe("draft.ts escaping", () => {
  it("escapes quotes", () => {
    expect(esc(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });
  it("safeUrl only allows http(s)", () => {
    expect(safeUrl("javascript:alert(1)")).toBe("#");
    expect(safeUrl("/relative")).toBe("#");
    expect(safeUrl("https://example.com/a b")).toMatch(/^https:\/\/example\.com\//);
  });
  it("renderDocHtml cannot be broken out of attributes", () => {
    const html = renderDocHtml(
      factsToDoc({
        name: `"><script>alert(1)</script>`,
        contact: { a: EVIL, b: "javascript:alert(1)", c: `x"@y.com` },
        experience: [{ role: "<img src=x onerror=alert(1)>", company: "c", bullets: ["</li><script>x</script>"] }],
      })
    );
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain('href="javascript');
    expect(html).not.toContain('" onmouseover=');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>x");
  });
});

describe("React UI XSS & URL safety", () => {
  it("ui sanitize helpers escape HTML and restrict URLs to http(s)", () => {
    expect(uiEsc(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
    expect(uiSafeUrl("javascript:alert(1)")).toBe("#");
    expect(uiSafeUrl("data:text/html,<script>alert(1)</script>")).toBe("#");
    expect(uiSafeUrl("/relative")).toBe("#");
    expect(uiSafeUrl("https://example.com/jobs/123")).toBe("https://example.com/jobs/123");
    expect(uiSafeUrl(EVIL)).not.toContain('"');
  });

  it("UI source has no dangerouslySetInnerHTML or ?token= URLs", () => {
    const uiSrcDir = path.resolve(new URL("../ui/src", import.meta.url).pathname);
    const files = walkFiles(uiSrcDir);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content, `${file} must not use dangerouslySetInnerHTML`).not.toContain("dangerouslySetInnerHTML");
      expect(content, `${file} must not put tokens in URLs`).not.toMatch(/\?token=/);
    }
  });
});

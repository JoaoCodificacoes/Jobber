import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { esc, safeUrl, renderCvHtml } from "../src/draft.js";

const EVIL = `https://x/" onmouseover="alert(1)`;

describe("draft.ts escaping", () => {
  it("escapes quotes", () => {
    expect(esc(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });
  it("safeUrl only allows http(s)", () => {
    expect(safeUrl("javascript:alert(1)")).toBe("#");
    expect(safeUrl("/relative")).toBe("#");
    expect(safeUrl("https://example.com/a b")).toMatch(/^https:\/\/example\.com\//);
  });
  it("renderCvHtml cannot be broken out of attributes", () => {
    const html = renderCvHtml(
      { name: `"><script>alert(1)</script>`, contact: { a: EVIL, b: "javascript:alert(1)", c: `x"@y.com` } },
      { company: "c", title: "t", location: "l" } as never,
      "s"
    );
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain('href="javascript');
    expect(html).not.toContain('" onmouseover=');
  });
});

describe("index.html escaping (chromium)", () => {
  it("malicious job fields do not create attributes", async () => {
    let chromium: any;
    try {
      chromium = createRequire(import.meta.url)("playwright").chromium;
    } catch {
      return; // playwright not installed here; skip
    }
    const src = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    const grab = (name: string) => {
      const m = src.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`));
      if (!m) throw new Error("missing " + name);
      return m[0];
    };
    const code = [grab("esc"), grab("safeUrl"), grab("mdToHtml")].join("\n");
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const r = await page.evaluate(
        ({ code, evil }: { code: string; evil: string }) => {
          const f = new Function(code + "; return {esc, safeUrl, mdToHtml};")();
          const root = document.createElement("div");
          root.innerHTML =
            `<article data-hash="${f.esc(evil)}"><a href="${f.esc(f.safeUrl(evil))}">x</a>` +
            `<a href="${f.esc(f.safeUrl("javascript:alert(1)"))}">y</a></article>` +
            f.mdToHtml(`[l](${evil}) [m](https://ok.example/p?a=1&b=2)`);
          const attrs = [...root.querySelectorAll("*")].flatMap((e) => e.getAttributeNames());
          return { attrs, hrefs: [...root.querySelectorAll("a")].map((a) => a.getAttribute("href")) };
        },
        { code, evil: EVIL }
      );
      expect(r.attrs.some((a: string) => a.startsWith("on"))).toBe(false);
      expect(r.hrefs).toContain("#");
      expect(r.hrefs.every((h: string | null) => !h!.startsWith("javascript"))).toBe(true);
    } finally {
      await browser.close();
    }
  });
});

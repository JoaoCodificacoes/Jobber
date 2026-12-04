import { describe, expect, it } from "vitest";
import { buildPagedUrls } from "../src/fetchers/paging.js";

const base = "https://apply.careers.microsoft.com/api/pcsx/search?api-version=v1.0&locale=en-us&domain=microsoft.com&%24top=100&%24skip=0";

describe("buildPagedUrls", () => {
  it("advances $skip for the default URL", () => {
    const urls = buildPagedUrls(base, 100, 3);
    expect(urls.map((u) => new URL(u).searchParams.get("$skip"))).toEqual(["0", "100", "200"]);
    expect(new Set(urls).size).toBe(3);
    for (const u of urls) {
      expect(new URL(u).searchParams.get("$top")).toBe("100");
      expect(new URL(u).searchParams.get("domain")).toBe("microsoft.com");
    }
  });

  it("handles a literal $skip and a different $top", () => {
    const urls = buildPagedUrls("https://x.test/api/pcsx/search?$top=20&$skip=40&q=a", 100, 2);
    expect(urls.map((u) => new URL(u).searchParams.get("$skip"))).toEqual(["0", "100"]);
    expect(new URL(urls[0]).searchParams.getAll("$top")).toEqual(["100"]);
  });

  it("rewrites start= when the captured XHR uses it", () => {
    const urls = buildPagedUrls("https://x.test/api/pcsx/search?start=300&q=a", 100, 2);
    expect(urls.map((u) => new URL(u).searchParams.get("start"))).toEqual(["0", "100"]);
    expect(new URL(urls[1]).searchParams.get("q")).toBe("a");
  });

  it("adds $skip when absent", () => {
    const urls = buildPagedUrls("https://x.test/api/pcsx/search?q=a", 50, 2);
    expect(urls.map((u) => new URL(u).searchParams.get("$skip"))).toEqual(["0", "50"]);
  });
});

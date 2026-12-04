import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { fetchNetflix } from "../src/fetchers/netflix.js";

const TOKEN = "digest-secret-token";

function mockDb(company: Record<string, unknown> | null) {
  return {
    prepare: (_sql: string) => ({
      bind: (..._args: unknown[]) => ({
        first: async () => company,
        run: async () => ({ success: true }),
        all: async () => ({ results: [] }),
      }),
    }),
  };
}

const ctx = { waitUntil() {}, passThroughOnException() {} };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("browser-board self call", () => {
  it("uses the SELF service binding with the token in a header, not the URL", async () => {
    const selfFetch = vi.fn(async (_req: Request) =>
      new Response(JSON.stringify({ ok: true, note: "scraped" }), {
        headers: { "content-type": "application/json" },
      })
    );
    const globalFetch = vi.fn();
    vi.stubGlobal("fetch", globalFetch);
    const ack = vi.fn();
    const env = {
      DB: mockDb({ id: 7, name: "Microsoft", board_type: "microsoft-web", slug: "ms", config_json: null }),
      SELF: { fetch: selfFetch },
      DIGEST_TOKEN: TOKEN,
    };
    await (worker as any).queue(
      { messages: [{ body: { type: "company", companyId: 7 }, ack, retry: vi.fn() }] },
      env
    );

    expect(globalFetch).not.toHaveBeenCalled();
    expect(selfFetch).toHaveBeenCalledTimes(1);
    const req = selfFetch.mock.calls[0][0];
    expect(req.method).toBe("POST");
    expect(req.url).not.toContain(TOKEN);
    expect(new URL(req.url).search).toBe("");
    expect(req.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(await req.json()).toEqual({ companyId: 7 });
    expect(ack).toHaveBeenCalled();
  });

  it("/admin/browser-scrape accepts companyId in the JSON body with a Bearer token", async () => {
    const env = { DB: mockDb(null), DIGEST_TOKEN: TOKEN };
    const res = await (worker as any).fetch(
      new Request("https://internal/admin/browser-scrape", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ companyId: 42 }),
      }),
      env,
      ctx
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, note: "company 42: not found" });
  });

  it("/admin/browser-scrape rejects a wrong token", async () => {
    const env = { DB: mockDb(null), DIGEST_TOKEN: TOKEN };
    const res = await (worker as any).fetch(
      new Request("https://internal/admin/browser-scrape", {
        method: "POST",
        headers: { authorization: "Bearer nope" },
        body: JSON.stringify({ companyId: 42 }),
      }),
      env,
      ctx
    );
    expect(res.status).toBe(404);
  });
});

describe("netflix ScrapingAnt fallback", () => {
  it("sends the API key as an x-api-key header, not a query param", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        if (url.startsWith("https://explore.jobs.netflix.net")) return new Response("", { status: 429 });
        return new Response(
          JSON.stringify({ count: 1, positions: [{ id: 1, name: "Eng", location: "Amsterdam" }] })
        );
      })
    );
    const jobs = await fetchNetflix({ proxy: { scrapingantApiKey: "sa-secret-key" } });
    expect(jobs).toHaveLength(1);
    const sa = calls.find((c) => c.url.startsWith("https://api.scrapingant.com"))!;
    expect(sa.url).not.toContain("sa-secret-key");
    expect(sa.url).not.toContain("x-api-key");
    expect(new Headers(sa.init?.headers).get("x-api-key")).toBe("sa-secret-key");
  });
});

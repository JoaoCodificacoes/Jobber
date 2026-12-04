import { describe, expect, it } from "vitest";
import { enforceRateLimit, rateLimitKey } from "../src/ratelimit.js";

const req = (ip?: string) => new Request("https://x/chat", { headers: ip ? { "cf-connecting-ip": ip } : {} });

describe("rate limiting", () => {
  it("keys by Clerk sub, then token, then IP", () => {
    expect(rateLimitKey(req("1.2.3.4"), { via: "clerk", userId: "user_1" })).toBe("clerk:user_1");
    expect(rateLimitKey(req("1.2.3.4"), { via: "token" })).toBe("token");
    expect(rateLimitKey(req("1.2.3.4"), null)).toBe("ip:1.2.3.4");
  });

  it("is a no-op without a binding", async () => {
    expect(await enforceRateLimit(undefined, req(), { via: "token" })).toBeNull();
  });

  it("returns 429 with Retry-After when the limiter says no", async () => {
    const seen: string[] = [];
    const limiter = { limit: async ({ key }: { key: string }) => (seen.push(key), { success: false }) };
    const res = await enforceRateLimit(limiter as RateLimit, req(), { via: "clerk", userId: "u" });
    expect(res?.status).toBe(429);
    expect(res?.headers.get("retry-after")).toBe("60");
    expect(seen).toEqual(["clerk:u"]);
  });

  it("passes when allowed and fails open on limiter errors", async () => {
    const ok = { limit: async () => ({ success: true }) } as RateLimit;
    const broken = { limit: async () => { throw new Error("boom"); } } as RateLimit;
    expect(await enforceRateLimit(ok, req(), null)).toBeNull();
    expect(await enforceRateLimit(broken, req(), null)).toBeNull();
  });
});

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { verifyClerkJwt, authorize, _resetJwksCache } from "../src/auth";

const HOST = "example.clerk.accounts.dev";
const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array | string) => {
  const u = typeof b === "string" ? enc.encode(b) : new Uint8Array(b);
  let s = "";
  for (const c of u) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function genKey(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
}
async function jwkOf(pair: CryptoKeyPair, kid: string) {
  const j = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { kid, kty: "RSA", n: j.n, e: j.e, alg: "RS256", use: "sig" };
}
async function sign(pair: CryptoKeyPair, kid: string, claims: Record<string, unknown>) {
  const h = b64u(JSON.stringify({ alg: "RS256", kid }));
  const p = b64u(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

let pair: CryptoKeyPair, pair2: CryptoKeyPair;
let jwksBody: { keys: unknown[] };
let fetchCount = 0;
const now = () => Math.floor(Date.now() / 1000);
const base = () => ({ sub: "user_1", iss: `https://${HOST}`, exp: now() + 60 });

beforeAll(async () => {
  pair = await genKey();
  pair2 = await genKey();
});
beforeEach(async () => {
  _resetJwksCache();
  fetchCount = 0;
  jwksBody = { keys: [await jwkOf(pair, "k1")] };
  vi.stubGlobal("fetch", async () => {
    fetchCount++;
    return new Response(JSON.stringify(jwksBody), { status: 200 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("verifyClerkJwt", () => {
  it("accepts a valid token", async () => {
    expect(await verifyClerkJwt(await sign(pair, "k1", base()), HOST)).toEqual({ ok: true, userId: "user_1" });
  });
  it("rejects expired", async () => {
    const t = await sign(pair, "k1", { ...base(), exp: now() - 10 });
    expect((await verifyClerkJwt(t, HOST)).ok).toBe(false);
  });
  it("rejects missing exp", async () => {
    const { exp: _e, ...c } = base();
    expect((await verifyClerkJwt(await sign(pair, "k1", c), HOST)).ok).toBe(false);
  });
  it("rejects missing or wrong iss", async () => {
    expect((await verifyClerkJwt(await sign(pair, "k1", { ...base(), iss: "https://evil.example" }), HOST)).ok).toBe(false);
    const { iss: _i, ...c } = base();
    expect((await verifyClerkJwt(await sign(pair, "k1", c), HOST)).ok).toBe(false);
  });
  it("rejects nbf in the future, allows small skew", async () => {
    expect((await verifyClerkJwt(await sign(pair, "k1", { ...base(), nbf: now() + 120 }), HOST)).ok).toBe(false);
    expect((await verifyClerkJwt(await sign(pair, "k1", { ...base(), nbf: now() + 2 }), HOST)).ok).toBe(true);
  });
  it("checks azp against allowlist when configured", async () => {
    const t = await sign(pair, "k1", { ...base(), azp: "https://a.example" });
    expect((await verifyClerkJwt(t, HOST, "https://b.example, https://a.example")).ok).toBe(true);
    expect((await verifyClerkJwt(t, HOST, "https://b.example")).ok).toBe(false);
    expect((await verifyClerkJwt(t, HOST, "")).ok).toBe(true);
    expect((await verifyClerkJwt(t, HOST)).ok).toBe(true);
  });
  it("rejects a bad signature", async () => {
    const t = await sign(pair2, "k1", base());
    expect((await verifyClerkJwt(t, HOST)).ok).toBe(false);
  });
  it("refetches JWKS on unknown kid, rate-limited to once per 60s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const exp = Math.floor(Date.now() / 1000) + 3600;
    expect((await verifyClerkJwt(await sign(pair, "k1", { ...base(), exp }), HOST)).ok).toBe(true);
    expect(fetchCount).toBe(1);

    // rotation: new key appears, cache is fresh (<60s) -> no refetch yet
    jwksBody = { keys: [await jwkOf(pair2, "k2")] };
    const t2 = await sign(pair2, "k2", { ...base(), exp });
    vi.setSystemTime(new Date("2026-01-01T00:00:10Z"));
    expect((await verifyClerkJwt(t2, HOST)).ok).toBe(false);
    expect(fetchCount).toBe(1);

    // after 60s, kid miss triggers a single refetch and succeeds
    vi.setSystemTime(new Date("2026-01-01T00:01:05Z"));
    expect((await verifyClerkJwt(t2, HOST)).ok).toBe(true);
    expect(fetchCount).toBe(2);
  });
});

describe("authorize", () => {
  const req = () => new Request("https://x/");
  it("compares DIGEST_TOKEN correctly", async () => {
    const env = { DIGEST_TOKEN: "secret-token" };
    expect(await authorize(req(), env, "secret-token")).toEqual({ ok: true, via: "token" });
    expect((await authorize(req(), env, "secret-tokex")).ok).toBe(false);
    expect((await authorize(req(), env, "short")).ok).toBe(false);
    expect((await authorize(req(), env, null)).ok).toBe(false);
  });
});

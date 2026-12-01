// Clerk JWT verification, Workers-native (WebCrypto, no deps).
// The JWKS comes from the instance's Frontend API host, derived from the
// publishable key (public by design; lives in wrangler [vars]).

export type AuthResult = { ok: true; userId: string } | { ok: false };

function b64urlToBytes(input: string): Uint8Array {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface JwtPayload {
  sub?: string;
  exp?: number;
  nbf?: number;
  iss?: string;
}

interface Jwks {
  keys?: { kid?: string; kty?: string; n?: string; e?: string; alg?: string; use?: string }[];
}

let jwksCache: { at: number; keys: NonNullable<Jwks["keys"]> } | null = null;

async function getJwks(fapiHost: string): Promise<NonNullable<Jwks["keys"]>> {
  if (jwksCache && Date.now() - jwksCache.at < 3600_000) return jwksCache.keys;
  const res = await fetch(`https://${fapiHost}/.well-known/jwks.json`);
  if (!res.ok) throw new Error(`jwks: HTTP ${res.status}`);
  const json = (await res.json()) as Jwks;
  jwksCache = { at: Date.now(), keys: json.keys ?? [] };
  return jwksCache.keys;
}

// Verifies a raw Clerk session JWT (no "Bearer " prefix).
export async function verifyClerkToken(token: string, fapiHost: string): Promise<AuthResult> {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false };

  let header: JwtHeader;
  let payload: JwtPayload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch {
    return { ok: false };
  }
  if (header.alg !== "RS256" || !payload.sub) return { ok: false };
  // Clerk session tokens always carry exp/nbf; allow 5s clock skew.
  const nowSec = Date.now() / 1000;
  if (typeof payload.exp !== "number" || payload.exp + 5 < nowSec) return { ok: false };
  if (typeof payload.nbf === "number" && payload.nbf - 5 > nowSec) return { ok: false };
  if (payload.iss && payload.iss !== `https://${fapiHost}`) return { ok: false };

  let keys: NonNullable<Jwks["keys"]>;
  try {
    keys = await getJwks(fapiHost);
  } catch {
    return { ok: false };
  }
  const jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA" && k.n && k.e);
  if (!jwk) return { ok: false };

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty ?? "RSA", n: jwk.n!, e: jwk.e! },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = b64urlToBytes(parts[2]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, data);
  return valid ? { ok: true, userId: payload.sub } : { ok: false };
}

const looksLikeJwt = (t: string) => t.split(".").length === 3;

// Constant-time-ish string compare for the shared legacy token.
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Combined gate during the migration: Clerk JWT or the legacy token.
// The credential may come from `Authorization: Bearer …` (API calls) or from
// `?token=` (plain links such as /draft/… that cannot set headers). Either
// location may hold a Clerk JWT or the legacy DIGEST_TOKEN.
export async function authorize(
  request: Request,
  env: { DIGEST_TOKEN?: string; CLERK_FAPI_HOST?: string },
  urlToken?: string | null
): Promise<{ ok: true; via: "clerk" | "token" } | { ok: false }> {
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : null;
  const candidates = [bearer, urlToken].filter((t): t is string => !!t);
  for (const token of candidates) {
    if (env.DIGEST_TOKEN && safeEqual(token, env.DIGEST_TOKEN)) return { ok: true, via: "token" };
    if (env.CLERK_FAPI_HOST && looksLikeJwt(token)) {
      const clerk = await verifyClerkToken(token, env.CLERK_FAPI_HOST);
      if (clerk.ok) return { ok: true, via: "clerk" };
    }
  }
  return { ok: false };
}

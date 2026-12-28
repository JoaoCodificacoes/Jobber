// Clerk JWT verification, Workers-native (WebCrypto, no deps).
// The JWKS comes from the instance's Frontend API host, derived from the
// publishable key (public by design; lives in wrangler [vars]).

export type AuthResult =
  | { ok: true; userId: string; aud?: string[]; scopes?: string[] }
  | { ok: false };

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
  azp?: string;
  // OAuth access tokens (e.g. Clerk as MCP authorization server) carry an
  // audience and granted scopes; Clerk session JWTs carry neither.
  aud?: string | string[];
  scope?: string | string[];
}

interface Jwks {
  keys?: { kid?: string; kty?: string; n?: string; e?: string; alg?: string; use?: string }[];
}

type JwkList = NonNullable<Jwks["keys"]>;
let jwksCache: { at: number; keys: JwkList } | null = null;

const JWKS_TTL_MS = 3600_000;
const JWKS_REFETCH_MIN_MS = 60_000; // rate limit for kid-miss refetches
const CLOCK_SKEW_S = 5;

/** Test hook: drop the in-memory JWKS cache. */
export function _resetJwksCache(): void {
  jwksCache = null;
}

async function fetchJwks(fapiHost: string): Promise<JwkList> {
  const res = await fetch(`https://${fapiHost}/.well-known/jwks.json`);
  if (!res.ok) throw new Error(`jwks: HTTP ${res.status}`);
  const json = (await res.json()) as Jwks;
  jwksCache = { at: Date.now(), keys: json.keys ?? [] };
  return jwksCache.keys;
}

async function getJwks(fapiHost: string): Promise<JwkList> {
  if (jwksCache && Date.now() - jwksCache.at < JWKS_TTL_MS) return jwksCache.keys;
  return fetchJwks(fapiHost);
}

// Find the signing key for a kid. On a miss, refetch once (at most once per
// JWKS_REFETCH_MIN_MS) to pick up key rotation before failing.
async function findJwk(fapiHost: string, kid: string | undefined) {
  const match = (keys: JwkList) =>
    keys.find((k) => k.kid === kid && k.kty === "RSA" && k.n && k.e);
  let jwk = match(await getJwks(fapiHost));
  if (!jwk && jwksCache && Date.now() - jwksCache.at >= JWKS_REFETCH_MIN_MS) {
    jwk = match(await fetchJwks(fapiHost));
  }
  return jwk;
}

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

/** Constant-time string comparison (compares fixed-length SHA-256 digests). */
export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

export async function verifyClerkToken(
  request: Request,
  fapiHost: string,
  authorizedParties?: string
): Promise<AuthResult> {
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return { ok: false };
  return verifyClerkJwt(auth.slice(7), fapiHost, authorizedParties);
}

export async function verifyClerkJwt(
  token: string,
  fapiHost: string,
  authorizedParties?: string
): Promise<AuthResult> {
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
  const nowS = Date.now() / 1000;
  if (typeof payload.exp !== "number" || payload.exp <= nowS) return { ok: false };
  if (payload.iss !== `https://${fapiHost}`) return { ok: false };
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > nowS + CLOCK_SKEW_S)) {
    return { ok: false };
  }
  // azp (authorized party): when an allowlist is configured, a present azp must be on it.
  // Session JWTs only: OAuth access tokens carry `aud` instead (their azp, if
  // any, is the OAuth client, not a page origin) and are audience-checked by
  // the caller (see verifyClerkOAuthToken).
  const parties = (authorizedParties ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (payload.aud === undefined && parties.length > 0 && payload.azp !== undefined && !parties.includes(payload.azp)) {
    return { ok: false };
  }

  let jwk;
  try {
    jwk = await findJwk(fapiHost, header.kid);
  } catch {
    return { ok: false };
  }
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
  if (!valid) return { ok: false };
  const aud =
    payload.aud === undefined ? undefined : Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const scopes =
    payload.scope === undefined
      ? undefined
      : Array.isArray(payload.scope)
        ? payload.scope
        : payload.scope.split(/\s+/).filter(Boolean);
  return { ok: true, userId: payload.sub, aud, scopes };
}

/**
 * Verify a Clerk OAuth access token for one specific resource (the MCP
 * endpoint URL). On top of verifyClerkJwt (signature, iss, exp, nbf) this
 * requires: an `aud` claim that includes `resource` exactly — a token minted
 * for any other audience (or with no audience, e.g. a session JWT) is
 * rejected — and every scope in `requiredScopes` present in the `scope`
 * claim. Clerk turns on `aud` when the first MCP server is registered in the
 * Dashboard (Agents -> MCP servers); the client must send that same URL as
 * the OAuth `resource` parameter.
 */
export async function verifyClerkOAuthToken(
  token: string,
  fapiHost: string,
  resource: string,
  requiredScopes: readonly string[]
): Promise<AuthResult> {
  const verified = await verifyClerkJwt(token, fapiHost);
  if (!verified.ok) return verified;
  if (!verified.aud || !verified.aud.includes(resource)) return { ok: false };
  const scopes = verified.scopes ?? [];
  if (!requiredScopes.every((s) => scopes.includes(s))) return { ok: false };
  return verified;
}

// Who authenticated. authorize() only proves identity; mapping a principal to
// a profile (and the allow-list / admin policy) lives in profile.ts.
export type Principal = { via: "clerk"; userId: string } | { via: "token" };

// Combined gate during the migration: Clerk JWT or the legacy token.
// A Clerk JWT is accepted from either the Authorization header or the
// ?token= query param (plain links like /draft/... cannot set headers);
// the legacy static token works from either place too.
export async function authorize(
  request: Request,
  env: { DIGEST_TOKEN?: string; CLERK_FAPI_HOST?: string; CLERK_AUTHORIZED_PARTIES?: string },
  urlToken?: string | null
): Promise<({ ok: true } & Principal) | { ok: false }> {
  const headerToken = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (env.CLERK_FAPI_HOST) {
    for (const t of [headerToken, urlToken]) {
      if (!t) continue;
      const clerk = await verifyClerkJwt(t, env.CLERK_FAPI_HOST, env.CLERK_AUTHORIZED_PARTIES);
      if (clerk.ok) return { ok: true, via: "clerk", userId: clerk.userId };
    }
  }
  const token = urlToken ?? headerToken;
  if (env.DIGEST_TOKEN && token && (await timingSafeEqualStr(token, env.DIGEST_TOKEN))) return { ok: true, via: "token" };
  return { ok: false };
}

// Per-principal rate limiting (DESIGN.md §7) via the Workers Rate Limiting
// binding ([[ratelimits]] in wrangler.toml): RL_STRICT (10/min) for expensive
// AI/secret-writing routes, RL_READ (120/min) for read APIs.
// No-op when the binding is absent (local dev, tests) or errors (fail open:
// the limiter is abuse protection, not an auth boundary).

export type RateLimitPrincipal =
  | { via: "clerk" | "token"; userId?: string }
  | { profileId: number; userId: number | null }
  | null
  | undefined;

export function rateLimitKey(request: Request, auth: RateLimitPrincipal): string {
  if (auth && "via" in auth) {
    if (auth.via === "clerk" && auth.userId) return `clerk:${auth.userId}`;
    if (auth.via === "token") return "token";
  }
  if (auth && "profileId" in auth) return `profile:${auth.profileId}`;
  return `ip:${request.headers.get("cf-connecting-ip") ?? "unknown"}`;
}

export async function enforceRateLimit(
  limiter: RateLimit | undefined,
  request: Request,
  auth: RateLimitPrincipal
): Promise<Response | null> {
  if (!limiter) return null;
  let success = true;
  try {
    ({ success } = await limiter.limit({ key: rateLimitKey(request, auth) }));
  } catch {
    return null;
  }
  if (success) return null;
  // The binding does not expose the window reset; both classes use a 60s period.
  return new Response(JSON.stringify({ error: "rate limited" }), {
    status: 429,
    headers: { "content-type": "application/json", "retry-after": "60" },
  });
}

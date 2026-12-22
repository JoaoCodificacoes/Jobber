// BYOK: the user's own AI provider API key (DESIGN.md §5).
// No consumer-subscription OAuth (Claude.ai/ChatGPT device flows are
// first-party only); the legitimate paid path is each user's own API key
// against the provider's official API.
//
// Keys are stored per-profile in D1, AES-GCM encrypted with the
// BYOK_MASTER_KEY worker secret (never plaintext, never logged or echoed).
// Decrypted only in memory at call time, used only for that user's drafts;
// scoring always stays on the free Workers AI default.

import type { CvDoc } from "./cv/doc.js";
import { buildPrompt, parseTailorResponse, type DraftContext, type TailorPatch } from "./draft.js";

export type ProviderId = "anthropic" | "gemini" | "grok" | "mistral" | "openai";

export interface ProviderModelOption {
  id: string;
  label: string;
  tier?: string;
}

// Default & curated models per provider; ordered flagship -> fast.
// Model IDs drift over time, so users can also enter and verify a custom ID.
export const PROVIDERS: Record<ProviderId, { label: string; model: string; models: ProviderModelOption[] }> = {
  anthropic: {
    label: "Anthropic (Claude)",
    model: "claude-sonnet-5-5",
    models: [
      { id: "claude-fable-5-2", label: "Claude Fable 5.2", tier: "frontier" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", tier: "flagship" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", tier: "balanced" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", tier: "fast" },
    ],
  },
  gemini: {
    label: "Google (Gemini)",
    model: "gemini-2.5-flash",
    models: [
      { id: "gemini-4-neon", label: "Gemini 4 Neon", tier: "flagship" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", tier: "balanced" },
      { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", tier: "reasoning" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", tier: "fast" },
    ],
  },
  grok: {
    label: "xAI (Grok)",
    model: "grok-4-fast",
    models: [
      { id: "grok-4.7", label: "Grok 4.7", tier: "flagship" },
      { id: "grok-4.6", label: "Grok 4.6", tier: "balanced" },
      { id: "grok-4-fast", label: "Grok 4 Fast", tier: "fast" },
    ],
  },
  mistral: {
    label: "Mistral",
    model: "mistral-small-latest",
    models: [
      { id: "mistral-large-latest", label: "Mistral Large (latest)", tier: "flagship" },
      { id: "mistral-small-latest", label: "Mistral Small (latest)", tier: "balanced" },
      { id: "ministral-3-14b", label: "Ministral 3 14B", tier: "fast" },
    ],
  },
  openai: {
    label: "OpenAI",
    model: "gpt-5-mini",
    models: [
      { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", tier: "flagship" },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", tier: "balanced" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", tier: "fast" },
      { id: "gpt-6-luna", label: "GPT-6 Luna", tier: "lightweight" },
      { id: "gpt-5-mini", label: "GPT-5 Mini", tier: "legacy" },
    ],
  },
};

// OpenAI-compatible chat-completions endpoints per non-Anthropic provider.
const OPENAI_COMPATIBLE_ENDPOINTS: Record<Exclude<ProviderId, "anthropic">, string> = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  grok: "https://api.x.ai/v1/chat/completions",
  mistral: "https://api.mistral.ai/v1/chat/completions",
  openai: "https://api.openai.com/v1/chat/completions",
};

export function sanitizeModel(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = v.trim();
  return /^[A-Za-z0-9._:\/-]{1,80}$/.test(m) ? m : null;
}

export function isProviderId(v: unknown): v is ProviderId {
  return v === "anthropic" || v === "gemini" || v === "grok" || v === "mistral" || v === "openai";
}

// ---- AES-GCM at-rest encryption (WebCrypto, Workers-native) ---------------

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Stored format history:
//   legacy (no prefix): b64(iv || ct), key = SHA-256(secret), no AAD.
//   "v2:"             : b64(iv || ct), key = HKDF-SHA256(secret, fixed salt/info),
//                       AAD = `${profileId}:${provider}` so a ciphertext only
//                       decrypts for the row it was written for (no swapping
//                       keys between profiles/providers).
// Legacy values still decrypt; decryptStoredKey() re-encrypts them to v2 on
// the first successful use (opportunistic upgrade).
const V2_PREFIX = "v2:";
const HKDF_SALT = new TextEncoder().encode("jobber/byok/hkdf-salt/v1");
const HKDF_INFO = new TextEncoder().encode("jobber/byok/aes-256-gcm/v2");

async function legacyKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
}

async function v2Key(secret: string): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: HKDF_INFO },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function aad(profileId: number, provider: ProviderId): Uint8Array {
  return new TextEncoder().encode(`${profileId}:${provider}`);
}

export function isLegacyCiphertext(stored: string): boolean {
  return !stored.startsWith(V2_PREFIX);
}

export async function encryptApiKey(
  secret: string,
  apiKey: string,
  profileId: number,
  provider: ProviderId
): Promise<string> {
  const key = await v2Key(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(profileId, provider) },
      key,
      new TextEncoder().encode(apiKey)
    )
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return V2_PREFIX + bytesToB64(out);
}

export async function decryptApiKey(
  secret: string,
  stored: string,
  profileId: number,
  provider: ProviderId
): Promise<string> {
  const legacy = isLegacyCiphertext(stored);
  const bytes = b64ToBytes(legacy ? stored : stored.slice(V2_PREFIX.length));
  const iv = bytes.slice(0, 12);
  const ct = bytes.slice(12);
  const plain = legacy
    ? await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await legacyKey(secret), ct)
    : await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: aad(profileId, provider) },
        await v2Key(secret),
        ct
      );
  return new TextDecoder().decode(plain);
}

// Decrypt a stored row; if it is still in the legacy format, re-encrypt it to
// v2 (bound to this profile/provider) and write it back. The upgrade is
// best-effort: a failed write never breaks the caller's decrypt.
export async function decryptStoredKey(
  db: D1Database,
  secret: string,
  profileId: number,
  row: ProviderRow
): Promise<string> {
  const apiKey = await decryptApiKey(secret, row.key_b64, profileId, row.provider);
  if (isLegacyCiphertext(row.key_b64)) {
    try {
      await saveProvider(
        db,
        profileId,
        row.provider,
        await encryptApiKey(secret, apiKey, profileId, row.provider),
        row.model ?? null
      );
    } catch {
      // keep the legacy value; it will be retried on next use
    }
  }
  return apiKey;
}

// ---- D1 persistence --------------------------------------------------------

export interface ProviderRow {
  provider: ProviderId;
  key_b64: string;
  model: string | null;
  is_default: boolean;
}

// Choose the provider for a draft: explicit request, else the default, else
// the most recently updated (rows arrive ordered by updated_at DESC).
export function pickProvider(rows: ProviderRow[], requested?: string | null): ProviderRow | undefined {
  if (requested) return rows.find((r) => r.provider === requested);
  return rows.find((r) => r.is_default) ?? rows[0];
}

export async function loadProviders(db: D1Database, profileId: number): Promise<ProviderRow[]> {
  const { results } = await db
    .prepare(
      "SELECT provider, key_b64, model, is_default FROM ai_providers WHERE profile_id = ? ORDER BY is_default DESC, updated_at DESC, id DESC"
    )
    .bind(profileId)
    .all<{ provider: string; key_b64: string; model: string | null; is_default: number }>();
  return (results ?? [])
    .filter((r) => isProviderId(r.provider))
    .map((r) => ({
      provider: r.provider as ProviderId,
      key_b64: r.key_b64,
      model: r.model,
      is_default: r.is_default === 1,
    }));
}

export async function saveProvider(
  db: D1Database,
  profileId: number,
  provider: ProviderId,
  keyB64: string,
  model: string | null = null
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ai_providers (profile_id, provider, key_b64, model, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, provider) DO UPDATE SET key_b64 = excluded.key_b64,
         model = excluded.model, updated_at = excluded.updated_at`
    )
    .bind(profileId, provider, keyB64, model, Math.floor(Date.now() / 1000))
    .run();
}

// Mark one configured provider as the profile's default (clears the others).
// Returns false if that provider has no saved key.
export async function setDefaultProvider(
  db: D1Database,
  profileId: number,
  provider: ProviderId
): Promise<boolean> {
  const row = await db
    .prepare("SELECT id FROM ai_providers WHERE profile_id = ? AND provider = ?")
    .bind(profileId, provider)
    .first();
  if (!row) return false;
  await db.batch([
    db.prepare("UPDATE ai_providers SET is_default = 0 WHERE profile_id = ?").bind(profileId),
    db
      .prepare("UPDATE ai_providers SET is_default = 1 WHERE profile_id = ? AND provider = ?")
      .bind(profileId, provider),
  ]);
  return true;
}

// Clear the profile's default BYOK provider so the UI defaults back to Free.
export async function clearDefaultProvider(db: D1Database, profileId: number): Promise<void> {
  await db.prepare("UPDATE ai_providers SET is_default = 0 WHERE profile_id = ?").bind(profileId).run();
}

export async function deleteProvider(
  db: D1Database,
  profileId: number,
  provider: ProviderId
): Promise<void> {
  await db
    .prepare("DELETE FROM ai_providers WHERE profile_id = ? AND provider = ?")
    .bind(profileId, provider)
    .run();
}

// ---- Provider calls ---------------------------------------------------------

interface AnthropicResponse {
  content?: { text?: string }[];
}

interface ChatCompletionsResponse {
  choices?: { message?: { content?: string } }[];
}

async function callAnthropic(apiKey: string, model: string, system: string, user: string): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 400,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!res.ok) throw new Error(`anthropic: HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
  const json = (await res.json()) as AnthropicResponse;
  return (json.content ?? []).map((c) => c.text ?? "").join("").trim();
}

async function callOpenAiCompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  system: string,
  user: string
): Promise<string> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 400,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`provider: HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
  const json = (await res.json()) as ChatCompletionsResponse;
  return (json.choices?.[0]?.message?.content ?? "").trim();
}

// Tailored summary via the user's own key; throws on any failure so the
// caller can fall back to the free default (DESIGN.md §5).
export async function tailorSummaryByok(
  provider: ProviderId,
  apiKey: string,
  doc: CvDoc,
  job: DraftContext,
  modelOverride?: string | null
): Promise<TailorPatch> {
  const { system, user } = buildPrompt(doc, job);
  const model = modelOverride || PROVIDERS[provider].model;
  const text =
    provider === "anthropic"
      ? await callAnthropic(apiKey, model, system, user)
      : await callOpenAiCompatible(OPENAI_COMPATIBLE_ENDPOINTS[provider], apiKey, model, system, user);
  const patch = parseTailorResponse(text);
  if (!patch.summary) throw new Error("empty response");
  return patch;
}

/** Raw system+user chat call via the user's own key. */
export async function callByokText(
  provider: ProviderId,
  apiKey: string,
  system: string,
  user: string,
  modelOverride?: string | null
): Promise<string> {
  const model = modelOverride || PROVIDERS[provider].model;
  return provider === "anthropic"
    ? callAnthropic(apiKey, model, system, user)
    : callOpenAiCompatible(OPENAI_COMPATIBLE_ENDPOINTS[provider], apiKey, model, system, user);
}

/** Raw system+user chat call via the user's own key (used by /draft/:uid/edit). */
export const editByok = callByokText;

export interface ModelCheckResult {
  valid: boolean;
  reason?: string;
  /** True when the failure was transient/network/5xx so the UI may offer a manual override. */
  transient?: boolean;
}

/**
 * Verifies a custom model ID against the provider's read-only models metadata
 * endpoint (zero token spend, keys always passed via headers).
 */
export async function verifyProviderModel(
  provider: ProviderId,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch = fetch
): Promise<ModelCheckResult> {
  const clean = sanitizeModel(model);
  if (!clean) {
    return { valid: false, reason: "Invalid model ID — use letters, numbers, . _ - / :" };
  }
  const target = provider === "gemini" ? clean.replace(/^models\//, "") : clean;
  if (!target) {
    return { valid: false, reason: "Invalid model ID — use letters, numbers, . _ - / :" };
  }
  const encoded = encodeURIComponent(target);
  let url: string;
  let headers: Record<string, string>;
  if (provider === "anthropic") {
    url = `https://api.anthropic.com/v1/models/${encoded}`;
    headers = { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  } else if (provider === "gemini") {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encoded}`;
    headers = { "x-goog-api-key": apiKey };
  } else if (provider === "grok") {
    url = `https://api.x.ai/v1/models/${encoded}`;
    headers = { authorization: `Bearer ${apiKey}` };
  } else if (provider === "mistral") {
    url = `https://api.mistral.ai/v1/models/${encoded}`;
    headers = { authorization: `Bearer ${apiKey}` };
  } else {
    url = `https://api.openai.com/v1/models/${encoded}`;
    headers = { authorization: `Bearer ${apiKey}` };
  }

  try {
    const res = await fetchFn(url, { method: "GET", headers });
    if (res.ok) return { valid: true };
    if (res.status === 404 || res.status === 400) {
      return { valid: false, reason: `Model "${clean}" was not found for ${PROVIDERS[provider].label}.` };
    }
    if (res.status === 401 || res.status === 403) {
      return { valid: false, reason: "Your saved API key was rejected or cannot access this model." };
    }
    return { valid: false, reason: `Provider returned HTTP ${res.status} — try again.`, transient: true };
  } catch {
    return { valid: false, reason: "Could not reach provider to verify model.", transient: true };
  }
}

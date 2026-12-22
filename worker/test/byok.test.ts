import { describe, expect, it } from "vitest";
import { clearDefaultProvider, decryptApiKey, decryptStoredKey, encryptApiKey, isLegacyCiphertext } from "../src/byok.js";

const SECRET = "test-master-secret";

// Reproduces the pre-v2 format: key = SHA-256(secret), no AAD, b64(iv||ct).
async function legacyEncrypt(secret: string, apiKey: string): Promise<string> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(apiKey)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return btoa(String.fromCharCode(...out));
}

describe("BYOK encryption", () => {
  it("round-trips in v2 format", async () => {
    const stored = await encryptApiKey(SECRET, "sk-abc123456", 1, "openai");
    expect(stored.startsWith("v2:")).toBe(true);
    expect(isLegacyCiphertext(stored)).toBe(false);
    expect(await decryptApiKey(SECRET, stored, 1, "openai")).toBe("sk-abc123456");
  });

  it("fails when AAD (profile/provider) does not match", async () => {
    const stored = await encryptApiKey(SECRET, "sk-abc123456", 1, "openai");
    await expect(decryptApiKey(SECRET, stored, 2, "openai")).rejects.toThrow();
    await expect(decryptApiKey(SECRET, stored, 1, "anthropic")).rejects.toThrow();
  });

  it("fails with the wrong master secret", async () => {
    const stored = await encryptApiKey(SECRET, "sk-abc123456", 1, "openai");
    await expect(decryptApiKey("other", stored, 1, "openai")).rejects.toThrow();
  });

  it("decrypts legacy values and upgrades them to v2", async () => {
    const legacy = await legacyEncrypt(SECRET, "sk-legacy-key");
    expect(isLegacyCiphertext(legacy)).toBe(true);
    expect(await decryptApiKey(SECRET, legacy, 1, "mistral")).toBe("sk-legacy-key");

    const writes: unknown[][] = [];
    const db = {
      prepare: () => ({
        bind: (...args: unknown[]) => ({
          run: async () => {
            writes.push(args);
            return {};
          },
        }),
      }),
    } as unknown as D1Database;
    const key = await decryptStoredKey(db, SECRET, 1, {
      provider: "mistral",
      key_b64: legacy,
      model: "mistral-large-latest",
      is_default: true,
    });
    expect(key).toBe("sk-legacy-key");
    expect(writes).toHaveLength(1);
    const [profileId, provider, upgraded, model] = writes[0] as [number, string, string, string | null];
    expect(profileId).toBe(1);
    expect(provider).toBe("mistral");
    expect(upgraded.startsWith("v2:")).toBe(true);
    expect(model).toBe("mistral-large-latest");
    expect(await decryptApiKey(SECRET, upgraded, 1, "mistral")).toBe("sk-legacy-key");
  });

  it("clears the default provider for a profile", async () => {
    const calls: { sql: string; args: unknown[] }[] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          run: async () => {
            calls.push({ sql, args });
            return {};
          },
        }),
      }),
    } as unknown as D1Database;
    await clearDefaultProvider(db, 42);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/SET is_default = 0 WHERE profile_id = \?/);
    expect(calls[0].args).toEqual([42]);
  });

  it("does not rewrite rows already in v2", async () => {
    const stored = await encryptApiKey(SECRET, "sk-abc123456", 1, "openai");
    let writes = 0;
    const db = { prepare: () => ({ bind: () => ({ run: async () => { writes++; } }) }) } as unknown as D1Database;
    expect(await decryptStoredKey(db, SECRET, 1, { provider: "openai", key_b64: stored, model: null, is_default: false })).toBe("sk-abc123456");
    expect(writes).toBe(0);
  });
});

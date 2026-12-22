import { describe, expect, it } from "vitest";
import { pickProvider, sanitizeModel, verifyProviderModel, PROVIDERS, isProviderId, type ProviderRow } from "../src/byok.js";

const row = (provider: ProviderRow["provider"], is_default = false): ProviderRow => ({
  provider, key_b64: "x", model: null, is_default,
});

describe("pickProvider", () => {
  const rows = [row("openai"), row("anthropic", true), row("mistral")];
  it("uses requested provider", () => expect(pickProvider(rows, "mistral")?.provider).toBe("mistral"));
  it("undefined when requested is not configured", () => expect(pickProvider([row("openai")], "anthropic")).toBeUndefined());
  it("uses default", () => expect(pickProvider(rows)?.provider).toBe("anthropic"));
  it("falls back to first", () => expect(pickProvider([row("openai"), row("mistral")])?.provider).toBe("openai"));
});

describe("models", () => {
  it("anthropic default is Claude 5", () => expect(PROVIDERS.anthropic.model).toBe("claude-sonnet-5-5"));
  it("gemini default is Gemini 2.5 Flash", () => expect(PROVIDERS.gemini.model).toBe("gemini-2.5-flash"));
  it("grok default is Grok 4 Fast", () => expect(PROVIDERS.grok.model).toBe("grok-4-fast"));
  it("accepts gemini and grok as provider ids", () => {
    expect(isProviderId("gemini")).toBe(true);
    expect(isProviderId("grok")).toBe(true);
    expect(isProviderId("unknown")).toBe(false);
  });
  it("sanitizeModel", () => {
    expect(sanitizeModel(" gpt-5-mini ")).toBe("gpt-5-mini");
    expect(sanitizeModel("bad model!")).toBeNull();
    expect(sanitizeModel(undefined)).toBeNull();
  });
  it("lists curated models including Claude Fable/Opus/Sonnet/Haiku", () => {
    expect(PROVIDERS.anthropic.models.map((m) => m.id)).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
    ]);
    for (const p of Object.values(PROVIDERS)) {
      expect(p.models.some((m) => m.id === p.model)).toBe(true);
    }
  });
  it("verifyProviderModel checks format and provider status without secrets in URLs", async () => {
    const bad = await verifyProviderModel("openai", "sk-secret", "bad model!");
    expect(bad.valid).toBe(false);

    const seen: { url: string; headers: Record<string, string> }[] = [];
    const okFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect((await verifyProviderModel("anthropic", "sk-secret", "claude-fable-5-2", okFetch)).valid).toBe(true);
    expect(seen[0].url).toBe("https://api.anthropic.com/v1/models/claude-fable-5-2");
    expect(seen[0].url).not.toContain("sk-secret");
    expect(seen[0].headers["x-api-key"]).toBe("sk-secret");

    expect((await verifyProviderModel("gemini", "gk-secret", "models/gemini-4-neon", okFetch)).valid).toBe(true);
    expect(seen[1].url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon");
    expect(seen[1].headers["x-goog-api-key"]).toBe("gk-secret");

    const notFound = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
    const nf = await verifyProviderModel("openai", "sk-secret", "gpt-nope", notFound);
    expect(nf.valid).toBe(false);
    expect(nf.transient).toBeUndefined();

    const err500 = (async () => new Response("err", { status: 503 })) as unknown as typeof fetch;
    const e5 = await verifyProviderModel("openai", "sk-secret", "gpt-6.3-astra", err500);
    expect(e5.valid).toBe(false);
    expect(e5.transient).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { pickProvider, sanitizeModel, PROVIDERS, isProviderId, type ProviderRow } from "../src/byok.js";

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
});

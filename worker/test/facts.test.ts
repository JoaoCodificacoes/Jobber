import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { extractCvFacts, factKeywords, loadFacts, saveFacts } from "../src/facts";

function fakeAi(content: string) {
  return {
    async run(_model: string, _inputs: Record<string, unknown>) {
      return { response: content };
    },
  };
}

describe("extractCvFacts", () => {
  it("parses a JSON object from the model output", async () => {
    const ai = fakeAi(
      'Sure! Here it is:\n{"name":"Ada Lovelace","contact":{"email":"ada@example.com"},"skills":{"Languages":["TypeScript","Python"]}}'
    );
    const facts = await extractCvFacts(ai, "Ada Lovelace ... CV text ...");
    expect(facts).not.toBeNull();
    expect(facts!.name).toBe("Ada Lovelace");
    expect((facts!.skills as Record<string, string[]>).Languages).toEqual(["TypeScript", "Python"]);
  });

  it("returns null when no JSON object is present", async () => {
    const ai = fakeAi("I could not parse that.");
    expect(await extractCvFacts(ai, "some text")).toBeNull();
  });

  it("returns null for invalid JSON", async () => {
    const ai = fakeAi('{"name": "Ada", oops');
    expect(await extractCvFacts(ai, "some text")).toBeNull();
  });

  it("returns null for non-object JSON", async () => {
    const ai = fakeAi('["name"]');
    expect(await extractCvFacts(ai, "some text")).toBeNull();
  });
});

describe("factKeywords", () => {
  it("flattens grouped skills, deduped case-insensitively", () => {
    const facts = {
      skills: {
        Languages: ["TypeScript", "python"],
        Tools: ["Docker", "typescript"],
      },
    };
    expect(factKeywords(facts).sort()).toEqual(["docker", "python", "typescript"]);
  });

  it("supports a plain skill array and omits empties", () => {
    expect(factKeywords({ skills: ["Go", " ", "Rust"] }).sort()).toEqual(["go", "rust"]);
    expect(factKeywords({})).toEqual([]);
  });
});

describe("saveFacts / loadFacts", () => {
  it("round-trips and upserts per profile", async () => {
    const db = FakeD1.withSchema();
    await saveFacts(db, 1, { name: "Ada", skills: { Languages: ["C"] } });
    expect((await loadFacts(db, 1))!.name).toBe("Ada");
    await saveFacts(db, 1, { name: "Ada L." });
    expect((await loadFacts(db, 1))!.name).toBe("Ada L.");
    expect(await loadFacts(db, 2)).toBeNull();
  });
});

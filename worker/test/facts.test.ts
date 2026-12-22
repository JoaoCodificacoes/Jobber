import { describe, expect, it } from "vitest";
import { FakeD1 } from "./fake-d1";
import { extractCvFacts, factKeywords, jsonCandidates, loadFacts, saveFacts } from "../src/facts";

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

  it("parses JSON wrapped in markdown fences with prose around it", async () => {
    const ai = fakeAi(
      'Here is the CV as JSON:\n```json\n{"name":"Ada Lovelace","summary_signal":"first program"}\n```\nLet me know if you need anything else.'
    );
    const facts = await extractCvFacts(ai, "some text");
    expect(facts).not.toBeNull();
    expect(facts!.name).toBe("Ada Lovelace");
  });

  it("parses JSON with trailing commas (repair pass)", async () => {
    const ai = fakeAi('{"name":"Ada", "skills":{"Languages":["TypeScript","Python",],},}');
    const facts = await extractCvFacts(ai, "some text");
    expect(facts).not.toBeNull();
    expect((facts!.skills as Record<string, string[]>).Languages).toEqual(["TypeScript", "Python"]);
  });

  it("parses JSON followed by prose containing braces, and skips prose objects without a name", async () => {
    const ai = fakeAi(
      '{"name":"Ada","skills":{"Languages":["C"]}}\nNote: see {"footnote": 1} for details.'
    );
    const facts = await extractCvFacts(ai, "some text");
    expect(facts).not.toBeNull();
    expect(facts!.name).toBe("Ada");
    expect((facts!.skills as Record<string, string[]>).Languages).toEqual(["C"]);
  });

  it("ignores braces inside JSON string values", async () => {
    const ai = fakeAi('{"name":"Ada","summary_signal":"wrote {braces} in notes"}');
    const facts = await extractCvFacts(ai, "some text");
    expect(facts).not.toBeNull();
    expect(facts!.name).toBe("Ada");
    expect(facts!.summary_signal).toBe("wrote {braces} in notes");
  });

  it("requests a max_tokens ceiling large enough for a full CV JSON", async () => {
    let inputs: Record<string, unknown> | null = null;
    const ai = {
      async run(_model: string, req: Record<string, unknown>) {
        inputs = req;
        return { response: '{"name":"Ada"}' };
      },
    };
    await extractCvFacts(ai, "some text");
    expect((inputs as { max_tokens?: number } | null)?.max_tokens).toBeGreaterThanOrEqual(4096);
  });

  it("instructs the model to keep every bullet, not a 1-2 line summary", async () => {
    let system = "";
    const ai = {
      async run(_model: string, req: Record<string, unknown>) {
        const msgs = req.messages as { role: string; content: string }[];
        system = msgs.find((m) => m.role === "system")?.content ?? "";
        return { response: '{"name":"Ada"}' };
      },
    };
    await extractCvFacts(ai, "some text");
    expect(system).toMatch(/EVERY bullet/i);
    expect(system).not.toMatch(/1-2 per role/);
  });

  it("exposes the raw model output on failure", async () => {
    const ai = fakeAi("no json at all");
    const rawOut: { raw?: string } = {};
    expect(await extractCvFacts(ai, "some text", rawOut)).toBeNull();
    expect(rawOut.raw).toBe("no json at all");
  });
});

describe("jsonCandidates", () => {
  it("returns balanced spans in document order", () => {
    expect(jsonCandidates('a {"x":1} b {"y":2}')).toEqual(['{"x":1}', '{"y":2}']);
  });

  it("skips unclosed spans and handles nesting", () => {
    expect(jsonCandidates('oops {"x":1')).toEqual([]);
    expect(jsonCandidates('{"a":{"b":2}}')).toEqual(['{"a":{"b":2}}']);
  });

  it("treats braces inside strings as literal", () => {
    expect(jsonCandidates('{"a":"}{"}')).toEqual(['{"a":"}{"}']);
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

function minimalPdf(lines: string[]): ArrayBuffer {
  const contentLines = lines.map((t, i) => `BT /F1 12 Tf 72 ${720 - i * 14} Td (${t}) Tj ET`).join("\n");
  const stream = `stream\n${contentLines}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\n${stream}`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
  return bytes.buffer;
}

describe("extractPdfCvText", () => {
  it("extracts text from a PDF buffer", async () => {
    const { extractPdfCvText } = await import("../src/facts");
    const text = await extractPdfCvText(minimalPdf(["Ada Lovelace", "Engineer: TypeScript and Python"]));
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("TypeScript");
  });

  it("rejects oversized PDFs", async () => {
    const { extractPdfCvText } = await import("../src/facts");
    const big = new ArrayBuffer(4_000_001);
    await expect(extractPdfCvText(big)).rejects.toThrow(/too large/);
  });
});

describe("countCvBulletLines", () => {
  it("counts bullet lines across glyphs", async () => {
    const { countCvBulletLines } = await import("../src/facts");
    expect(countCvBulletLines("• one\n– two\n· three\n▪ four\n* five\n- six")).toBe(6);
  });
  it("counts mixed bullet and plain lines only for bullets", async () => {
    const { countCvBulletLines } = await import("../src/facts");
    expect(countCvBulletLines("Role at Company\n• did a thing\nplain text\n  - indented bullet")).toBe(2);
  });
  it("returns zero when there are none", async () => {
    const { countCvBulletLines } = await import("../src/facts");
    expect(countCvBulletLines("just prose\nmore prose")).toBe(0);
  });
});

describe("extractCvFacts bullet-drop guard", () => {
  const CV = "Ada Lovelace\nEngineer\n• bullet one\n• bullet two\n• bullet three";

  it("retries once when the model drops bullets and uses the fuller output", async () => {
    const { extractCvFacts } = await import("../src/facts");
    let calls = 0;
    const ai = {
      async run() {
        calls += 1;
        const bullets = calls === 1 ? ["bullet one"] : ["bullet one", "bullet two", "bullet three"];
        return { response: JSON.stringify({ name: "Ada", experience: [{ role: "Engineer", company: "X", bullets }] }) };
      },
    };
    const facts = await extractCvFacts(ai as never, CV);
    expect(calls).toBeLessThanOrEqual(2);
    expect((facts!.experience as { bullets: string[] }[])[0].bullets).toHaveLength(3);
  });

  it("keeps the first output when the retry is not fuller", async () => {
    const { extractCvFacts } = await import("../src/facts");
    let calls = 0;
    const ai = {
      async run() {
        calls += 1;
        const bullets = calls === 1 ? ["bullet one", "bullet two"] : ["bullet one"];
        return { response: JSON.stringify({ name: "Ada", experience: [{ role: "Engineer", company: "X", bullets }] }) };
      },
    };
    const facts = await extractCvFacts(ai as never, CV);
    expect(calls).toBe(2);
    expect((facts!.experience as { bullets: string[] }[])[0].bullets).toHaveLength(2);
  });

  it("does not retry when every bullet is kept", async () => {
    const { extractCvFacts } = await import("../src/facts");
    let calls = 0;
    const ai = {
      async run() {
        calls += 1;
        return { response: JSON.stringify({ name: "Ada", experience: [{ role: "Engineer", company: "X", bullets: ["bullet one", "bullet two", "bullet three"] }] }) };
      },
    };
    const facts = await extractCvFacts(ai as never, CV);
    expect(calls).toBe(1);
    expect((facts!.experience as { bullets: string[] }[])[0].bullets).toHaveLength(3);
  });
});

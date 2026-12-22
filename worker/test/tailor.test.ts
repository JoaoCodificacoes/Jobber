import { describe, expect, it } from "vitest";
import { bulletCost, buildBullets, selectBullets, type Bullet } from "../src/tailor.js";
import { cleanSummary, parseTailorResponse } from "../src/draft.js";
import { factsToDoc, renderDocHtml, tailorDoc } from "../src/cv/doc.js";

const FACTS = {
  name: "Ada",
  skills: { Languages: ["Java", "Go", "TypeScript"] },
  experience: [
    {
      role: "Engineer",
      company: "Viator, a Tripadvisor Company",
      location: "Lisbon, PT",
      stack: ["Java", "Kubernetes"],
      bullets: ["Built a payments ledger in Java", "Ran Kubernetes in production", "Wrote design docs"],
    },
  ],
  projects: [{ name: "Sidecar", stack: ["Go"], bullets: ["CLI tool in Go"] }],
};

describe("renderer (Phase 0)", () => {
  it("experience sub-line is Company | Location — never a stack dump", () => {
    const exp = factsToDoc(FACTS).sections.find((s) => s.kind === "experience")!;
    expect(exp.entries![0].sub).toBe("Viator, a Tripadvisor Company");
    expect(exp.entries![0].subRight).toBe("Lisbon, PT");
    expect(exp.entries![0].sub ?? "").not.toContain("Java");
    expect(exp.entries![0].sub ?? "").not.toContain("Kubernetes");
  });

  it("projects print the stack after the name (Jake's \\resumeProjectHeading)", () => {
    const projects = factsToDoc(FACTS).sections.find((s) => s.kind === "projects")!;
    expect(projects.entries![0].titleNote).toBe("Go");
    expect(renderDocHtml(factsToDoc(FACTS))).toContain('<span class="jr-title">Sidecar</span> | <span class="jr-note">Go</span>');
  });

  it("cleanSummary strips and flags [UNSUPPORTED], or reports unsupported: false", () => {
    expect(cleanSummary("Led payments. [UNSUPPORTED] anyway,")).toEqual({
      summary: "Led payments. anyway",
      unsupported: true,
    });
    expect(cleanSummary("Plain honest summary.")).toEqual({
      summary: "Plain honest summary.",
      unsupported: false,
    });
  });

  it("parseTailorResponse accepts the JSON patch shape and drops unknown skills is caller's job", () => {
    const patch = parseTailorResponse('{"summary":"Payments engineer.","skills_order":["Go","Java"],"skills_promotions":["Java"]}');
    expect(patch.summary).toBe("Payments engineer.");
    expect(patch.unsupported).toBe(false);
    expect(patch.skills_order).toEqual(["Go", "Java"]);
    expect(patch.skills_promotions).toEqual(["Java"]);
  });

  it("parseTailorResponse degrades to a plain-text summary", () => {
    const patch = parseTailorResponse("A good old plain summary.");
    expect(patch.summary).toBe("A good old plain summary.");
    expect(patch.skills_order).toEqual([]);
  });
});

describe("bullet selection optimizer (Phase 2)", () => {
  it("zero-coverage bullets are never selected", () => {
    const bullets: Bullet[] = [
      { id: "a", text: "Built things in Java", cost: 1, covers: new Set(["Java"]) },
      { id: "b", text: "Wrote docs", cost: 1, covers: new Set() },
    ];
    const picked = selectBullets(bullets, 10, () => 1);
    expect(picked.map((b) => b.id)).toEqual(["a"]);
  });

  it("respects the budget and picks in greedy coverage order", () => {
    const bullets: Bullet[] = [
      { id: "a", text: "Java and Go", cost: 3, covers: new Set(["Java", "Go"]) },
      { id: "b", text: "Kubernetes", cost: 3, covers: new Set(["Kubernetes"]) },
      { id: "c", text: "Java again", cost: 3, covers: new Set(["Java"]) },
    ];
    const picked = selectBullets(bullets, 6, () => 0);
    expect(picked.map((b) => b.id)).toEqual(["a", "b"]);
  });

  it("is deterministic", () => {
    const bullets: Bullet[] = [
      { id: "a", text: "Java", cost: 1, covers: new Set(["Java"]) },
      { id: "b", text: "Go", cost: 1, covers: new Set(["Go"]) },
    ];
    expect(selectBullets(bullets, 2, () => 0.5)).toEqual(selectBullets(bullets, 2, () => 0.5));
  });

  it("bulletCost estimates rendered lines", () => {
    expect(bulletCost("short")).toBe(1);
    expect(bulletCost("x".repeat(200))).toBe(3);
  });

  it("buildBullets covers only keywords present in the bullet (honest by construction)", () => {
    const bullets = buildBullets(FACTS, ["Java", "Kafka", "Go"]);
    const ledger = bullets.find((b) => b.text.includes("payments ledger"))!;
    expect([...ledger.covers]).toContain("Java");
    expect([...ledger.covers]).not.toContain("Kafka");
    const docs = bullets.find((b) => b.text.includes("design docs"))!;
    expect(docs.covers.size).toBe(0);
  });
});

describe("draft document (D2/D3 acceptance)", () => {
  it("never ships [UNSUPPORTED] or review notes in the printable CV", () => {
    const cleaned = cleanSummary("Led payments teams. [UNSUPPORTED] Kafka experience.");
    expect(cleaned.unsupported).toBe(true);
    const html = renderDocHtml(tailorDoc(factsToDoc(FACTS), { summary: cleaned.summary }));
    expect(html).not.toContain("[UNSUPPORTED]");
    expect(html).not.toMatch(/DRAFT|review every line|could not be sourced/i);
    expect(html).toContain("Led payments teams.");
  });

  it("renders Company | Location on the italic sub-line, not a stack dump", () => {
    const html = renderDocHtml(factsToDoc(FACTS));
    const sub = html.match(/<div class="jr-row jr-sub"><span>([^<]*)<\/span><span>([^<]*)<\/span><\/div>/);
    expect(sub?.[1]).toBe("Viator, a Tripadvisor Company");
    expect(sub?.[2]).toBe("Lisbon, PT");
  });

  it("bullet selection keeps a role's lead bullet when none was selected", () => {
    const doc = tailorDoc(factsToDoc(FACTS), { selectedBullets: new Set(["CLI tool in Go"]) });
    const exp = doc.sections.find((s) => s.kind === "experience")!;
    expect(exp.entries![0].bullets).toEqual(["Built a payments ledger in Java"]);
    const proj = doc.sections.find((s) => s.kind === "projects")!;
    expect(proj.entries![0].bullets).toEqual(["CLI tool in Go"]);
  });
});

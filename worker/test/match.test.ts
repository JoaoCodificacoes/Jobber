import { describe, expect, it } from "vitest";
import {
  bm25Scores,
  coverageTable,
  factVocabulary,
  levelExcluded,
  normalizeTerm,
  simulateAts,
  stripHtml,
  tokenize,
} from "../src/match.js";

const FACTS = {
  skills: { Languages: ["Java", "Go", "TypeScript"], Tools: ["Kubernetes"] },
  experience: [
    { role: "Engineer", company: "Viator, a Tripadvisor Company", location: "Lisbon, PT", stack: ["Java"], bullets: ["Built payments ledger in Java", "Ran Kubernetes in production"] },
  ],
};

describe("match engine", () => {
  it("aliases normalize (js->javascript, k8s->kubernetes, postgres->postgresql)", () => {
    expect(normalizeTerm("JS")).toBe("javascript");
    expect(normalizeTerm("k8s")).toBe("kubernetes");
    expect(normalizeTerm("Postgres")).toBe("postgresql");
  });

  it("factVocabulary includes skills, stacks and bullet tokens", () => {
    const vocab = new Set(factVocabulary(FACTS));
    expect(vocab.has("java")).toBe(true);
    expect(vocab.has("kubernetes")).toBe(true);
    expect(vocab.has("payments")).toBe(true);
  });

  it("BM25 gives a matching doc a higher score than an unrelated doc", () => {
    const [hit, miss] = bm25Scores("java kubernetes", ["java kubernetes payments", "gardening roses"]);
    expect(hit).toBeGreaterThan(0);
    expect(hit).toBeGreaterThan(miss);
  });

  it("coverageTable marks covered and missing requirements with evidence", () => {
    const table = coverageTable(["Java in production", "Kafka"], FACTS);
    expect(table[0].inFacts).toBe(true);
    expect(table[0].evidence).toBe("java");
    expect(table[1].inFacts).toBe(false);
    expect(table[1].evidence).toBeUndefined();
  });

  it("levelExcluded word-matches exclude_levels without substring false hits", () => {
    expect(levelExcluded("Senior Staff Engineer", ["senior", "staff"])).toBe(true);
    expect(levelExcluded("Payment Engineer (Seniority)", ["senior"])).toBe(false);
  });

  it("stripHtml removes tags and decodes entities", () => {
    expect(stripHtml("<p>Java &amp; Go</p>")).toBe("Java & Go");
  });

  it("simulateAts reports per-keyword covered/missing and a score", () => {
    const r = simulateAts("Built systems with Java and Kubernetes", "java kafka", ["Java", "Kafka", "Kubernetes"]);
    expect(r.covered).toContain("Java");
    expect(r.missing).toContain("Kafka");
    expect(r.score).toBe(Math.round((200 / 3)));
  });

  it("tokenize drops stopwords", () => {
    expect(tokenize("3+ years of experience with Java")).not.toContain("with");
  });
});

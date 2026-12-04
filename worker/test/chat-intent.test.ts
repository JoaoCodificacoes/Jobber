import { describe, expect, it } from "vitest";
import { parseIntentRules } from "../src/chat.js";

type Row = [string, string, string[] | null, "A" | "B" | "C" | null, string | null];

const rows: Row[] = [
  // message, intent, terms (null = don't check), tier, status
  // UI chips
  ["What's new today?", "digest", [], null, null],
  ["Payments roles in Dublin", "search", ["payments", "dublin"], "B", null],
  ["Show my pipeline", "pipeline", [], null, null],
  ["Track Stripe as applied", "track", ["stripe"], null, "applied"],
  ["Draft a CV for Adyen", "draft", ["adyen"], null, null],
  // digest
  ["latest", "digest", [], null, null],
  ["Show me the digest", "digest", [], null, null],
  // digest must not swallow searches
  ["latest payments jobs in Lisbon", "search", ["payments", "lisbon"], null, null],
  ["new jobs in fintech", "search", ["fintech"], null, null],
  // generic verbs are not track
  ["jobs that let me move to Amsterdam", "search", ["let", "amsterdam"], "B", null],
  ["roles that set me up for success", "search", null, null, null],
  ["update me on remote roles", "search", null, null, null],
  // status only in track context
  ["what do they offer", "search", ["do", "they", "offer"], null, null],
  // tier phrases do not become terms
  ["remote europe", "search", [], "A", null],
  ["remote europe payments", "search", ["payments"], "A", null],
  ["senior backend in Portugal", "search", ["senior", "backend"], "A", null],
  // explicit track constructions
  ["mark Stripe as interviewing", "track", ["stripe"], null, "interviewing"],
  ["I applied to Adyen", "track", ["adyen"], null, "applied"],
  ["applied for Wise", "track", ["wise"], null, "applied"],
  ["move Klarna to offer", "track", ["klarna"], null, "offer"],
  ["set Revolut status to rejected", "track", ["revolut"], null, "rejected"],
  ["track Monzo", "track", ["monzo"], null, "applied"],
];

describe("parseIntentRules", () => {
  it.each(rows)("%s", (msg, intent, terms, tier, status) => {
    const r = parseIntentRules(msg)!;
    expect(r).not.toBeNull();
    expect(r.intent).toBe(intent);
    if (terms) expect(r.terms).toEqual(terms);
    expect(r.tier).toBe(tier);
    expect(r.status).toBe(status);
  });

  it("returns null for empty input", () => {
    expect(parseIntentRules("   ")).toBeNull();
  });

  it("does not leak status words into terms", () => {
    expect(parseIntentRules("track Stripe applied")!.terms).toEqual(["stripe"]);
  });
});

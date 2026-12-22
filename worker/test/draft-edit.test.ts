import { describe, expect, it } from "vitest";
import { applyOps, parseEditOpsResponse, validateOp, type EditOp } from "../src/edit.js";

const FACTS = { skills: { Languages: ["Java", "Go", "TypeScript"], Tools: ["Kubernetes"] } };
const SUMMARY = "Payments engineer with Java and Go experience.";

describe("applyOps (pure reducer)", () => {
  it("replaces a range", () => {
    const op: EditOp = { kind: "replace", blockId: "summary", range: [0, 8], text: "Ledger" };
    expect(applyOps(SUMMARY, [op])).toBe("Ledger engineer with Java and Go experience.");
  });
  it("inserts at an offset", () => {
    const op: EditOp = { kind: "insert", blockId: "summary", at: 0, text: "Senior " };
    expect(applyOps(SUMMARY, [op])).toBe("Senior " + SUMMARY);
  });
  it("applies multiple ops sequentially", () => {
    const ops: EditOp[] = [
      { kind: "replace", blockId: "summary", range: [0, 8], text: "Ledger" },
      { kind: "insert", blockId: "summary", at: 0, text: "A " },
    ];
    expect(applyOps(SUMMARY, ops)).toBe("A Ledger engineer with Java and Go experience.");
  });
  it("ignores out-of-bounds ops", () => {
    expect(applyOps(SUMMARY, [{ kind: "replace", blockId: "summary", range: [0, 9999], text: "x" }])).toContain("Payments");
    expect(applyOps(SUMMARY, [{ kind: "insert", blockId: "summary", at: -3, text: "x" }])).toBe(SUMMARY);
  });
  it("skills-reorder is a no-op on plain text", () => {
    expect(applyOps(SUMMARY, [{ kind: "skills-reorder", order: {} }])).toBe(SUMMARY);
  });
});

describe("validateOp (server-side enforcement)", () => {
  it("rejects body-block ops with the immutable toast reason", () => {
    const v = validateOp({ kind: "replace", blockId: "experience", range: [0, 3], text: "x" }, "summary", SUMMARY, FACTS);
    expect(v.ok).toBe(false);
    expect(v.reason).toBe("Body is immutable — drafts only tailor Summary and Skills.");
  });
  it("rejects out-of-range summary ops", () => {
    const v = validateOp({ kind: "replace", blockId: "summary", range: [0, 99999], text: "x" }, "summary", SUMMARY, FACTS);
    expect(v.ok).toBe(false);
    expect(v.reason).toContain("out of bounds");
  });
  it("accepts an exact permutation for skills-reorder", () => {
    const v = validateOp(
      { kind: "skills-reorder", order: { Languages: ["TypeScript", "Java", "Go"] } },
      "skills",
      "",
      FACTS
    );
    expect(v.ok).toBe(true);
  });
  it("rejects a reorder that invents a skill", () => {
    const v = validateOp(
      { kind: "skills-reorder", order: { Languages: ["Java", "Go", "Rust"] } },
      "skills",
      "",
      FACTS
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toContain("not in the facts");
  });
});

describe("parseEditOpsResponse", () => {
  it("accepts good ops and rejects a new-skill reorder without applying it", () => {
    const reply = JSON.stringify([
      { kind: "replace", blockId: "summary", range: [0, 8], text: "Ledger" },
      { kind: "skills-reorder", order: { Languages: ["Java", "Go", "Rust"] } },
    ]);
    const { ops, rejected } = parseEditOpsResponse(reply, "summary", SUMMARY, FACTS);
    expect(ops).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toContain("not in the facts");
  });

  it("body op is rejected and the draft text is unchanged", () => {
    const reply = JSON.stringify([{ kind: "replace", blockId: "experience", range: [0, 3], text: "x" }]);
    const { ops, rejected } = parseEditOpsResponse(reply, "summary", SUMMARY, FACTS);
    expect(ops).toHaveLength(0);
    expect(rejected[0].reason).toContain("Body is immutable");
  });

  it("sequential ranges are validated against the text as it evolves", () => {
    const reply = JSON.stringify([
      { kind: "insert", blockId: "summary", at: 0, text: "Senior " },
      { kind: "replace", blockId: "summary", range: [SUMMARY.length, SUMMARY.length + 3], text: "!" },
    ]);
    const { ops } = parseEditOpsResponse(reply, "summary", SUMMARY, FACTS);
    expect(ops).toHaveLength(2);
  });
});

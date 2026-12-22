import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE, scoreJob, type AiLike } from "../src/ai.js";

const VALID = `{"requirements":[{"req":"3+ years Java","evidence":"none","weight":"hard"}],"quality":70,"pay_hint":{"currency":"EUR","range":[50,70],"basis":"est"},"quality_flags":[],"red_flags":[],"company_notes":"good"}`;

describe("scoreJob output parsing", () => {
  it("parses complete JSON wrapped in markdown fences on the first call", async () => {
    let calls = 0;
    const ai = {
      async run() {
        calls += 1;
        return { choices: [{ message: { content: "```json\n" + VALID + "\n```" } }] };
      },
    } as unknown as AiLike;
    const r = await scoreJob(ai, DEFAULT_PROFILE, { title: "Payments Engineer", location: "Dublin, Ireland", company: "Stripe" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.record.quality).toBe(70);
      expect(r.record.requirements[0].req).toBe("3+ years Java");
      expect(r.record.hard_requirements).toContain("3+ years Java");
    }
    expect(calls).toBe(1);
  });

  it("retries once when the first response is truncated mid-JSON", async () => {
    let calls = 0;
    const ai = {
      async run() {
        calls += 1;
        return {
          choices: [
            { message: { content: calls === 1 ? '```json\n{"quality": 85, "pay_hint": {"curr' : VALID } },
          ],
        };
      },
    } as unknown as AiLike;
    const r = await scoreJob(ai, DEFAULT_PROFILE, { title: "Payments Engineer", location: "Dublin, Ireland", company: "Stripe" });
    expect(r.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("reports unparseable after the retry also fails", async () => {
    const ai = {
      async run() {
        return { choices: [{ message: { content: "no json at all" } }] };
      },
    } as unknown as AiLike;
    const r = await scoreJob(ai, DEFAULT_PROFILE, { title: "Payments Engineer", location: "Dublin, Ireland", company: "Stripe" });
    expect(r.ok).toBe(false);
  });
});

const FACTS = {
  skills: { Languages: ["Java", "Go"], Tools: ["Kubernetes"] },
  experience: [{ role: "Payments Engineer", company: "Ledger Co", stack: ["Java"], bullets: ["Built a payments ledger in Java", "Ran Kubernetes in production"] }],
};

function mapperReply(requirements: { req: string; evidence: string; weight: "hard" | "soft" }[]): string {
  return JSON.stringify({
    requirements,
    quality: 70,
    pay_hint: { currency: "EUR", range: [50, 70], basis: "est" },
    quality_flags: [],
    red_flags: [],
    company_notes: "ok",
  });
}

describe("three-layer fit scoring", () => {
  it("computes fit in code from verified evidence (2 hard covered of 2 hard + 1 soft -> 88)", async () => {
    const ai = {
      async run() {
        return { choices: [{ message: { content: mapperReply([
          { req: "3+ years Java", evidence: "Built a payments ledger in Java", weight: "hard" },
          { req: "Kubernetes in production", evidence: "Ran Kubernetes in production", weight: "hard" },
          { req: "Kafka", evidence: "none", weight: "soft" },
        ]) } }] };
      },
    } as unknown as AiLike;
    const r = await scoreJob(ai, DEFAULT_PROFILE, { title: "Payments Engineer", location: "Lisbon, Portugal", company: "Stripe" }, FACTS);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // covered 2 hard (weight 3) of 2, 0 soft of 1 -> round(100 * 6 / 7) = 86
    expect(r.record.fit).toBe(86);
    expect(r.record.requirements).toHaveLength(3);
    expect(r.record.fit_breakdown!.missing).toContain("Kafka");
    expect(r.record.fit_breakdown!.note).toContain("fit 86");
  });

  it("uncovered when the model claims false evidence not present in facts (anti-hallucination)", async () => {
    const ai = {
      async run() {
        return { choices: [{ message: { content: mapperReply([
          { req: "Rust experience", evidence: "wrote the Rust compiler", weight: "hard" },
        ]) } }] };
      },
    } as unknown as AiLike;
    const r = await scoreJob(ai, DEFAULT_PROFILE, { title: "Payments Engineer", location: "Lisbon, Portugal", company: "Stripe" }, FACTS);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record.fit).toBe(0);
    expect(r.record.fit_breakdown!.covered).toHaveLength(0);
    expect(r.record.fit_breakdown!.missing).toContain("Rust experience");
  });

  it("level gate: excluded title -> no AI call, fit 0, flag set", async () => {
    let calls = 0;
    const ai = {
      async run() {
        calls += 1;
        return { choices: [{ message: { content: mapperReply([]) } }] };
      },
    } as unknown as AiLike;
    const r = await scoreJob(ai, DEFAULT_PROFILE, { title: "Senior Staff Engineer", location: "Berlin, Germany", company: "ACME" }, FACTS);
    expect(calls).toBe(0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record.fit).toBe(0);
    expect(r.record.quality_flags).toContain("level-excluded");
    expect(r.record.level_excluded).toBe(true);
  });

  it("same job scored twice yields an identical fit (deterministic core)", async () => {
    const reply = mapperReply([
      { req: "Java", evidence: "Java", weight: "hard" },
      { req: "Go", evidence: "Go", weight: "soft" },
    ]);
    const ai = { async run() { return { choices: [{ message: { content: reply } }] }; } } as unknown as AiLike;
    const job = { title: "Payments Engineer", location: "Lisbon, Portugal", company: "Stripe" };
    const a = await scoreJob(ai, DEFAULT_PROFILE, job, FACTS);
    const b = await scoreJob(ai, DEFAULT_PROFILE, job, FACTS);
    expect(a.ok && b.ok && a.record.fit === b.record.fit).toBe(true);
  });
});

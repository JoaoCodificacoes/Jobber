import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE, scoreJob, type AiLike } from "../src/ai.js";

const VALID = `{"fit":80,"quality":70,"pay_hint":{"currency":"EUR","range":[50,70],"basis":"est"},"quality_flags":[],"hard_requirements":["3+ years Java"],"soft_requirements":[],"red_flags":[],"company_notes":"good"}`;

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
    if (r.ok) expect(r.record.fit).toBe(80);
    expect(calls).toBe(1);
  });

  it("retries once when the first response is truncated mid-JSON", async () => {
    let calls = 0;
    const ai = {
      async run() {
        calls += 1;
        return {
          choices: [
            { message: { content: calls === 1 ? '```json\n{"fit": 20, "quality": 85, "pay_hint": {"curr' : VALID } },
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

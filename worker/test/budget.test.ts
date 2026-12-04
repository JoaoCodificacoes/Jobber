import { describe, expect, it, vi } from "vitest";
import { BudgetExhaustedError, createBudget } from "../src/budget.js";

const okFetch = () => vi.fn(async () => new Response("ok")) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

describe("createBudget", () => {
  it("counts fetches and forwards arguments", async () => {
    const base = okFetch();
    const b = createBudget(3, base);
    const res = await b.fetch("https://example.com/a", { method: "POST" });
    expect(await res.text()).toBe("ok");
    expect(base).toHaveBeenCalledWith("https://example.com/a", { method: "POST" });
    expect(b.used()).toBe(1);
    expect(b.remaining()).toBe(2);
  });

  it("refuses fetches past the limit without calling the network", async () => {
    const base = okFetch();
    const b = createBudget(2, base);
    await b.fetch("https://example.com/1");
    await b.fetch("https://example.com/2");
    await expect(b.fetch("https://example.com/3")).rejects.toBeInstanceOf(BudgetExhaustedError);
    expect(base).toHaveBeenCalledTimes(2);
    expect(b.remaining()).toBe(0);
  });

  it("take() claims slots for non-fetch subrequests and shares the limit", async () => {
    const base = okFetch();
    const b = createBudget(4, base);
    expect(b.take()).toBe(true);
    expect(b.take(2)).toBe(true);
    expect(b.remaining()).toBe(1);
    expect(b.take(2)).toBe(false); // all-or-nothing
    expect(b.remaining()).toBe(1);
    await b.fetch("https://example.com/");
    expect(b.take()).toBe(false);
    await expect(b.fetch("https://example.com/")).rejects.toThrow(/budget exhausted/);
    expect(b.used()).toBe(4);
  });

  it("counts a fetch even when the request fails", async () => {
    const base = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    const b = createBudget(5, base);
    await expect(b.fetch("https://example.com/")).rejects.toThrow("network down");
    expect(b.used()).toBe(1);
  });

  it("rejects negative takes", () => {
    const b = createBudget(5, okFetch());
    expect(b.take(-3)).toBe(false);
    expect(b.remaining()).toBe(5);
  });

  it("models a large Greenhouse board: 20 list pages leave room for descriptions + scores", async () => {
    const b = createBudget(48, okFetch());
    for (let p = 0; p < 20; p++) await b.fetch(`https://job-boards.greenhouse.io/x?page=${p}`);
    // processCompany: fetch a description only if budget covers it plus every pending score.
    let pending = 0;
    for (let job = 0; job < 30; job++) {
      if (b.remaining() - pending < 2) break;
      await b.fetch(`https://job-boards.greenhouse.io/x/jobs/${job}`);
      pending++;
    }
    let scored = 0;
    while (b.take(1)) scored++;
    expect(pending).toBe(14);
    expect(scored).toBe(14);
    expect(b.used()).toBe(48);
  });
});

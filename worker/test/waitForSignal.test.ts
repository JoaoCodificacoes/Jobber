import { describe, it, expect, vi, afterEach } from "vitest";
import { waitForSignal } from "../src/fetchers/browser.js";

afterEach(() => vi.useRealTimers());

function fakePage(resp: "early" | "never", sel: "early" | "never") {
  return {
    waitForResponse: (pred: (r: { url(): string }) => boolean) =>
      resp === "early"
        ? new Promise<void>((r) => setTimeout(() => (pred({ url: () => "https://x/api/pcsx/search?a" }) ? r() : undefined), 3000))
        : new Promise<void>(() => {}),
    waitForSelector: () => (sel === "early" ? new Promise<void>((r) => setTimeout(r, 5000)) : new Promise<void>(() => {})),
  } as any;
}

describe("waitForSignal", () => {
  it("returns early when the response arrives", async () => {
    vi.useFakeTimers();
    const p = waitForSignal(fakePage("early", "early"), { response: (u) => u.includes("/api/pcsx/search"), selector: "a", timeoutMs: 12000 });
    await vi.advanceTimersByTimeAsync(3000);
    const r = await p;
    expect(r.signal).toBe("response");
    expect(r.ms).toBe(3000);
  });
  it("returns on selector when it is first", async () => {
    vi.useFakeTimers();
    const p = waitForSignal(fakePage("never", "early"), { response: () => true, selector: "a" });
    await vi.advanceTimersByTimeAsync(5000);
    expect((await p).signal).toBe("selector");
  });
  it("resolves (no throw) at the cap", async () => {
    vi.useFakeTimers();
    const p = waitForSignal(fakePage("never", "never"), { response: () => true, selector: "a" });
    let settled = false;
    p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(11999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ signal: "timeout", ms: 12000 });
  });
  it("swallows rejections from page waits", async () => {
    vi.useFakeTimers();
    const page = { waitForResponse: () => Promise.reject(new Error("t")), waitForSelector: () => Promise.reject(new Error("t")) } as any;
    const p = waitForSignal(page, { response: () => true, selector: "a" });
    await vi.advanceTimersByTimeAsync(12000);
    expect((await p).signal).toBe("timeout");
  });
});

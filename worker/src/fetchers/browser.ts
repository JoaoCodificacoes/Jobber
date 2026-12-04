import type { RawJob } from "../types.js";
import { buildPagedUrls } from "./paging.js";

// Browser-rendering fetchers for boards that block every serverless path
// (verified): Microsoft pcsx (WAF fingerprint), Apple (empty-200 soft block,
// client-rendered), Meta (GraphQL session tokens), JetBrains (static JSON
// retired, JS app).
//
// Strategy: a real Chrome via the BROWSER binding executes the site's own JS.
// For Microsoft/Apple we then re-call their JSON APIs *from inside the page*
// (real cookies + browser fingerprint, and in-page fetches don't count
// against the Worker subrequest limit). For Meta/JetBrains we scrape the
// rendered DOM. Sessions are closed in `finally` — free-tier browser time is
// ~2 min/day, so keep timeouts short and bail early.

type Request = { url(): string; headers(): Record<string, string>; method(): string; continue(): Promise<void> };
type Page = {
  goto(u: string, o?: unknown): Promise<unknown>;
  waitForSelector(s: string, o?: unknown): Promise<unknown>;
  evaluate<T>(fn: unknown, ...args: unknown[]): Promise<T>;
  setRequestInterception(v: boolean): Promise<void>;
  on(ev: string, fn: (r: Request) => void): void;
};

type Browser = {
  newPage(): Promise<Page>;
  close(): Promise<void>;
};

const NAV = { waitUntil: "domcontentloaded", timeout: 25000 };
const WAIT = { timeout: 15000 };

async function withPage<T>(env: { BROWSER?: unknown }, fn: (page: Page) => Promise<T>): Promise<T> {
  if (!env.BROWSER) throw new Error("no BROWSER binding");
  const { default: puppeteer } = await import("@cloudflare/puppeteer");
  const browser = (await (puppeteer as unknown as { launch(b: unknown): Promise<Browser> }).launch(env.BROWSER));
  try {
    return await fn(await browser.newPage());
  } finally {
    await browser.close();
  }
}

// ---- Microsoft: in-page pcsx call -------------------------------------------
export async function fetchMicrosoftWeb(opts: { browser?: unknown }): Promise<RawJob[]> {
  const env = { BROWSER: opts.browser };
  return withPage(env, async (page) => {
    // Microsoft careers runs on Eightfold ("careers-eightFoldCareerUrl" in the
    // home page markup): apply.careers.microsoft.com/careers, with the public
    // Eightfold jobs API at /api/apply/v2/jobs. The API 403s serverless
    // clients, so we call it from inside the page: same-origin, real cookies,
    // real browser fingerprint, and in-page fetches don't count as Worker
    // subrequests.
    // Capture the jobs XHR the careers SPA itself makes and replay that exact
    // URL: Eightfold 403s plain fetches but answers the site's own request.
    const apiReq: { url: string } = { url: "https://apply.careers.microsoft.com/api/pcsx/search?api-version=v1.0&locale=en-us&domain=microsoft.com&%24top=100&%24skip=0" };
    const reqHeaders: Record<string, string> = {};
    await page.setRequestInterception(true);
    page.on("request", (r: Request) => {
      if (r.url().includes("/api/pcsx/search")) {
        apiReq.url = r.url();
        Object.assign(reqHeaders, r.headers());
      }
      void r.continue();
    });
    await page.goto("https://apply.careers.microsoft.com/careers", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector("body", { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 12000));
    const pageUrls = buildPagedUrls(apiReq.url, 100, 12);
    return page.evaluate(async (reqInfo: { urls: string[]; headers?: Record<string, string> }) => {
      const jobs: { externalId: string; title: string; locationText: string; url: string }[] = [];
      const seen = new Set<string>();
      let total = Infinity;
      for (const target of reqInfo.urls) {
        if (jobs.length >= total) break;
        const r = await fetch(target, {
          headers: { accept: "application/json", ...(reqInfo.headers ?? {}) },
        });
        if (!r.ok) throw new Error(`pcsx in-page HTTP ${r.status} for ${target.slice(0, 200)}`);
        const body: any = await r.json();
        const data = body.data ?? body;
        const positions = data.positions ?? [];
        total = data.count ?? data.total ?? body.totalJobs ?? Infinity;
        let added = 0;
        for (const p of positions) {
          const externalId = String(p.id ?? p.displayJobId ?? "");
          if (!externalId || seen.has(externalId)) continue;
          seen.add(externalId);
          added++;
          const loc = p.locationsText ?? p.location ?? (p.locations ?? []).map((l: any) => l.name ?? l).filter(Boolean).join(", ") ?? "";
          jobs.push({
            externalId,
            title: (p.name ?? p.title ?? "").trim(),
            locationText: String(loc).trim(),
            url: p.canonicalPositionUrl ?? "",
          });
        }
        if (added === 0) break; // empty page or only repeats: pagination exhausted/stuck
      }
      return jobs;
    }, { urls: pageUrls, headers: reqHeaders });
  });
}

// ---- Apple: in-page POST to their search API --------------------------------
export async function fetchAppleWeb(opts: { browser?: unknown }): Promise<RawJob[]> {
  const env = { BROWSER: opts.browser };
  return withPage(env, async (page) => {
    // Apple's search API serves an empty 200 even to a real (headless)
    // Chrome, so scrape the rendered results page instead. Results are
    // client-rendered; give each city a few seconds to paint before
    // extracting detail links from the DOM.
    const cities = ["Lisbon", "London", "Dublin"];
    const jobs: RawJob[] = [];
    const seen = new Set<string>();
    for (const city of cities) {
      await page.goto(`https://jobs.apple.com/en-us/search/result?location=${encodeURIComponent(city)}`, { waitUntil: "domcontentloaded", timeout: 30000 });
      await new Promise((r) => setTimeout(r, 12000));
      const pageJobs: RawJob[] = await page.evaluate(domExtractor, "/detail/");
      for (const j of pageJobs) {
        if (!seen.has(j.externalId)) {
          seen.add(j.externalId);
          if (!j.locationText) j.locationText = city;
          jobs.push(j);
        }
      }
    }
    if (jobs.length === 0) {
      const info: string = await page.evaluate(async () => {
        const doc: any = (globalThis as any).document;
        const hrefs: string[] = [...doc.querySelectorAll("a[href]")]
          .map((a: any) => a.getAttribute("href"))
          .filter((h: string) => h && h.length > 1)
          .slice(0, 25);
        return `BODY ${(doc.body?.innerText ?? "").replace(/\n+/g, " / ").slice(0, 350)};;HREFS ${hrefs.join(" | ").slice(0, 120)}`;
      });
      throw new Error(`apple 0 jobs; hrefs: ${info.slice(0, 450)}`);
    }
    return jobs;
  });
}

// ---- Meta + JetBrains: rendered-DOM anchor extraction -----------------------
const domExtractor = async (hrefPattern: string) => {
  const doc: any = (globalThis as any).document;
  const anchors: any[] = [...doc.querySelectorAll(`a[href*="${hrefPattern}"]`)];
  const seen = new Set<string>();
  const jobs: { externalId: string; title: string; locationText: string; url: string }[] = [];
  for (const a of anchors) {
    const href: string = a.getAttribute("href") ?? "";
    const idm = href.match(/(\d{4,})/);
    const id = idm ? idm[1] : href;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const title = (a.innerText || a.textContent || "").trim().split("\n")[0];
    if (!title || title.length < 3) continue;
    const card = a.closest("li,article") ?? a.parentElement;
    const lines: string[] = (card?.innerText ?? "").split("\n").map((x: string) => x.trim()).filter(Boolean);
    const loc = lines.find((l: string, i: number) => i > 0 && l !== title && /[A-Z][a-z]+,\s|[A-Z][a-z]+ [A-Z]/.test(l)) ?? "";
    const origin: string = (globalThis as any).location?.origin ?? "";
    jobs.push({
      externalId: id,
      title,
      locationText: loc,
      url: href.startsWith("http") ? href : origin + (href.startsWith("/") ? "" : "/") + href,
    });
  }
  return jobs;
};

export async function fetchMetaWeb(opts: { browser?: unknown }): Promise<RawJob[]> {
  const env = { BROWSER: opts.browser };
  return withPage(env, async (page) => {
    await page.goto("https://www.metacareers.com/jobs/", NAV);
    try {
      await page.waitForSelector('a[href*="/jobs/"]', { timeout: 15000 });
    } catch {
      /* fall through: extract whatever rendered */
    }
    return page.evaluate(domExtractor, "/jobs/");
  });
}

export async function fetchJetBrainsWeb(opts: { browser?: unknown }): Promise<RawJob[]> {
  const env = { BROWSER: opts.browser };
  return withPage(env, async (page) => {
    await page.goto("https://www.jetbrains.com/careers/jobs/", NAV);
    try {
      await page.waitForSelector('a[href*="job"]', { timeout: 15000 });
    } catch {
      /* fall through */
    }
    return page.evaluate(domExtractor, "job");
  });
}

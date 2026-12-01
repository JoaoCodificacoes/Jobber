import type { RawJob } from "../types.js";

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

type Request = { url(): string; continue(): Promise<void> };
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
    // The real search page knows the correct pcsx URL shape (our hand-built
    // one gets a rendered 404). Capture the pcsx XHR the page itself makes,
    // then replay it in the same browser context to read the JSON.
    const pcsxUrls: string[] = [];
    const apiUrls: string[] = [];
    await page.setRequestInterception(true);
    page.on("request", (r: Request) => {
      if (r.url().includes("pcsx")) pcsxUrls.push(r.url());
      if (/api|search|graphql|jobs|pcsx/i.test(r.url())) apiUrls.push(r.url());
      void r.continue();
    });
    await page.goto("https://careers.microsoft.com/professionals/search", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector("body", { timeout: 20000 });
    // give the page a few seconds to fire its search XHR
    await new Promise((r) => setTimeout(r, 15000));
    if (pcsxUrls.length === 0) {
      const info: string = await page.evaluate(async () => {
        const doc: any = (globalThis as any).document;
        const hrefs: string[] = [...doc.querySelectorAll("a[href]")]
          .map((a: any) => a.getAttribute("href"))
          .filter((h: string) => h && /job/i.test(h))
          .slice(0, 10);
        return `${(globalThis as any).location?.href}\njob-ish hrefs: ${hrefs.join(" | ")}\nbody: ${(doc.body?.innerText ?? "").replace(/\n+/g, " / ").slice(0, 400)}`;
      });
      throw new Error(`microsoft: no pcsx XHR; other api urls: ${apiUrls.slice(0, 6).join(" | ").slice(0, 300)}; ${info.slice(0, 200)}`);
    }
    const first = pcsxUrls[0];
    const jobs: RawJob[] = [];
    let total = Infinity;
    for (let skip = 0; skip < 400 && jobs.length < total; skip += 100) {
      const target = skip === 0
        ? first
        : first.replace(/([?&])((?:%24skip|\$skip)=)[0-9]+/, (_m, pre: string) => `${pre}%24skip=${skip}`);
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.waitForSelector("body", { timeout: 20000 });
      const text: string = await page.evaluate(async () => {
        const doc: any = (globalThis as any).document;
        return doc.body?.innerText ?? doc.body?.textContent ?? "";
      });
      const jsonStart = text.indexOf("{");
      if (jsonStart === -1) throw new Error(`pcsx: no JSON (skip ${skip}); got: ${text.slice(0, 100)}`);
      const body: any = JSON.parse(text.slice(jsonStart));
      total = body.totalJobs ?? 0;
      for (const p of body.jobPostings ?? []) {
        jobs.push({
          externalId: String(p.id ?? p.jobId ?? ""),
          title: (p.title ?? "").trim(),
          locationText: (p.locations ?? []).map((l: any) => l.name).filter(Boolean).join(", "),
          url: p.jobPostingUrl ?? "",
        });
      }
      if ((body.jobPostings ?? []).length === 0) break;
    }
    return jobs;
  });
}

// ---- Apple: in-page POST to their search API --------------------------------
export async function fetchAppleWeb(opts: { browser?: unknown }): Promise<RawJob[]> {
  const env = { BROWSER: opts.browser };
  return withPage(env, async (page) => {
    await page.goto("https://jobs.apple.com/en-us/search", NAV);
    await page.waitForSelector("body", WAIT);
    return page.evaluate(async () => {
      const jobs: { externalId: string; title: string; locationText: string; url: string }[] = [];
      let total = Infinity;
      for (let p = 1; p <= 20 && jobs.length < total; p++) {
        const body = { query: "", filters: {}, page: p, locale: "en-us", sort: "newest" };
        const r = await fetch("/api/v1/search", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`apple in-page HTTP ${r.status}`);
        const j: any = await r.json();
        const res = j.res ?? {};
        total = res.totalRecords ?? 0;
        for (const s of res.searchResults ?? []) {
          const posting = s.postings?.[0] ?? s;
          jobs.push({
            externalId: String(posting.postingId ?? s.id ?? ""),
            title: (posting.postingName ?? s.postingName ?? "").trim(),
            locationText: (s.jobSummary?.locationsText ?? posting.locationsText ?? (s.jobLocations ?? []).map((l: any) => l.label).join(", ") ?? "").trim(),
            url: `https://jobs.apple.com/en-us/posting/${posting.postingId ?? ""}`.replace(/\/$/, ""),
          });
        }
        if ((res.searchResults ?? []).length === 0) break;
      }
      return jobs;
    });
  });
}

// ---- Meta + JetBrains: rendered-DOM anchor extraction -----------------------
const domExtractor = (hrefPattern: string) => async () => {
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
    return page.evaluate(domExtractor("/jobs/"));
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
    return page.evaluate(domExtractor("job"));
  });
}

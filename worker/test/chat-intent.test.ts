import { describe, expect, it } from "vitest";
import { boardHintFromHtml, detectCompanyDeep, detectCompanyFromUrl, parseChatIntent, parseIntentRules } from "../src/chat.js";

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

describe("add_company intent", () => {
  it("detects add-company phrasing with a board URL", () => {
    const r = parseIntentRules("Add company https://boards.greenhouse.io/embed/acme")!;
    expect(r.intent).toBe("add_company");
    expect(r.companyUrl).toBe("https://boards.greenhouse.io/embed/acme");
  });

  it("captures an explicitly named company", () => {
    const r = parseIntentRules("can you add Company Northwind https://jobs.lever.co/northwind please")!;
    expect(r.intent).toBe("add_company");
    expect(r.companyName).toBe("Northwind");
  });

  it("ignores URLs without add/company wording", () => {
    expect(parseIntentRules("show me https://boards.greenhouse.io/embed/stripe jobs")).not.toBeNull();
  });
});

describe("detectCompanyFromUrl", () => {
  it("classifies hosted board URLs", () => {
    expect(detectCompanyFromUrl("https://boards.greenhouse.io/embed/acme")).toMatchObject({ boardType: "greenhouse", slug: "acme" });
    expect(detectCompanyFromUrl("https://boards.ashbyhq.com/acme-co")).toMatchObject({ boardType: "ashby", slug: "acme-co" });
    expect(detectCompanyFromUrl("https://jobs.lever.co/acme")).toMatchObject({ boardType: "lever", slug: "acme" });
    expect(detectCompanyFromUrl("https://jobs.smartrecruiters.com/AcmeCo")).toMatchObject({ boardType: "smartrecruiters", slug: "acmeco" });
  });

  it("extracts host+site config from a Workday URL", () => {
    expect(detectCompanyFromUrl("https://acme.wd5.myworkdayjobs.com/en-US/acmecareers")).toMatchObject({
      boardType: "workday",
      config: { host: "acme.wd5.myworkdayjobs.com", site: "acmecareers" },
    });
  });

  it("returns null for unsupported URLs", () => {
    expect(detectCompanyFromUrl("https://acme.com/careers")).toBeNull();
  });
});

describe("careers-page sniffing", () => {
  it("finds the underlying board link in a careers page", () => {
    const html = `<html><a href="https://jobs.lever.co/palantir">Open roles</a></html>`;
    expect(boardHintFromHtml(html)).toBe("https://jobs.lever.co/palantir");
  });

  it("finds embedded greenhouse boards", () => {
    const html = `<iframe src="https://boards.greenhouse.io/embed/acme"></iframe>`;
    expect(boardHintFromHtml(html)).toBe("https://boards.greenhouse.io/embed/acme");
  });

  it("returns null for pages with no board hint", () => {
    expect(boardHintFromHtml("<html>just some careers text</html>")).toBeNull();
  });

  it("classifies a careers URL by fetching the page once", async () => {
    const fake = (async (_url: unknown) =>
      new Response('<script>window.location="https://jobs.lever.co/palantir"</script>', { status: 200 })) as unknown as typeof fetch;
    const d = await detectCompanyDeep("https://www.palantir.com/careers/", fake);
    expect(d).toMatchObject({ boardType: "lever", slug: "palantir", name: "Palantir", via: "careers-page" });
  });

  it("returns null when the careers page exposes no board", async () => {
    const fake = (async () => new Response("<html>no jobs here</html>", { status: 200 })) as unknown as typeof fetch;
    expect(await detectCompanyDeep("https://acme.com/careers", fake)).toBeNull();
  });

  it("classifies direct board URLs without fetching", async () => {
    const fail = (async () => { throw new Error("should not fetch"); }) as unknown as typeof fetch;
    expect(await detectCompanyDeep("https://boards.ashbyhq.com/acme", fail)).toMatchObject({ boardType: "ashby", via: "direct" });
  });
});

describe("JS-rendered careers pages (API-URL hints)", () => {
  it("sniffs a greenhouse boards-api preload out of the page", () => {
    const html = `<link as="fetch" crossorigin href="https://boards-api.greenhouse.io/v1/boards/duolingo/departments" rel="preload"/>`;
    expect(boardHintFromHtml(html)).toBe("https://boards-api.greenhouse.io/v1/boards/duolingo/departments");
  });

  it("resolves careers.duolingo.com to greenhouse:duolingo", async () => {
    const html = `<title>Careers at Duolingo</title><link as="fetch" crossorigin href="https://boards-api.greenhouse.io/v1/boards/duolingo/departments" rel="preload"/>`;
    const fake = (async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
    expect(await detectCompanyDeep("https://careers.duolingo.com/#careers", fake)).toMatchObject({
      boardType: "greenhouse",
      slug: "duolingo",
      name: "Duolingo",
      via: "careers-page",
    });
  });

  it("extracts the slug from the greenhouse embed widget (?for=)", () => {
    expect(detectCompanyFromUrl("https://boards.greenhouse.io/embed/job_board?for=duolingo")).toMatchObject({
      boardType: "greenhouse",
      slug: "duolingo",
    });
  });

  it("sniffs ashby posting-api references", () => {
    expect(detectCompanyFromUrl("https://api.ashbyhq.com/posting-api/job-board/notion")).toMatchObject({
      boardType: "ashby",
      slug: "notion",
    });
  });
});

describe("ashby jobs-domain links", () => {
  it("extracts the org from jobs.ashbyhq.com/<org>/<uuid> links", () => {
    expect(detectCompanyFromUrl("https://jobs.ashbyhq.com/notion/05e14247-17c4-4e98-9a13-53828a4e2f13")).toMatchObject({
      boardType: "ashby",
      slug: "notion",
    });
  });

  it("resolves notion.com/careers to ashby:notion via embedded job links", async () => {
    const html = `<a href="https://jobs.ashbyhq.com/notion/05e14247-17c4-4e98-9a13-53828a4e2f13">Software Engineer</a>`;
    const fake = (async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
    expect(await detectCompanyDeep("https://www.notion.com/careers", fake)).toMatchObject({
      boardType: "ashby",
      slug: "notion",
      name: "Notion",
      via: "careers-page",
    });
  });
});

describe("fixed-endpoint and smartrecruiters API patterns", () => {
  it.each([
    ["https://www.amazon.jobs/en/search", "amazon", "amazon"],
    ["https://careers.microsoft.com/vacancies", "microsoft", "microsoft"],
    ["https://explore.jobs.netflix.net/jobs", "netflix", "netflix"],
    ["https://www.google.com/about/careers/applications/", "google", "google"],
    ["https://jobs.apple.com/en-us/search", "apple-web", "apple"],
    ["https://www.metacareers.com/jobs/", "meta-web", "meta"],
    ["https://www.jetbrains.com/careers/jobs/", "jetbrains-web", "jetbrains"],
    ["https://api.smartrecruiters.com/v1/companies/uber/postings?limit=10", "smartrecruiters", "uber"],
  ])("%s -> %s:%s", (url, boardType, slug) => {
    expect(detectCompanyFromUrl(url)).toMatchObject({ boardType, slug });
  });
});

describe("parseChatIntent BYOK routing", () => {
  it("skips BYOK and Workers AI when rules match", async () => {
    let called = false;
    const ai = { run: async () => { called = true; return {}; } };
    const r = await parseChatIntent(ai, "What's new today?", {
      byokCall: async () => { called = true; return "{}"; },
    });
    expect(r.intent).toBe("digest");
    expect(r.source).toBe("rules");
    expect(called).toBe(false);
  });

  it("uses BYOK when rules return null", async () => {
    let aiCalled = false;
    const ai = { run: async () => { aiCalled = true; return {}; } };
    const r = await parseChatIntent(ai, "?", {
      byokCall: async () => JSON.stringify({ intent: "pipeline", terms: [], reply: "Checking." }),
    });
    expect(r.intent).toBe("pipeline");
    expect(r.source).toBe("model");
    expect(r.usedByok).toBe(true);
    expect(aiCalled).toBe(false);
  });

  it("falls back to Workers AI when BYOK throws or returns invalid JSON", async () => {
    const errors: unknown[] = [];
    const ai = {
      run: async () => ({ response: JSON.stringify({ intent: "digest", terms: [], reply: "Fallback." }) }),
    };
    const r = await parseChatIntent(ai, "?", {
      byokCall: async () => { throw new Error("boom"); },
      onByokError: (e) => errors.push(e),
    });
    expect(r.intent).toBe("digest");
    expect(r.usedByok).toBe(false);
    expect(errors).toHaveLength(1);

    const r2 = await parseChatIntent(ai, "?", {
      byokCall: async () => "not json at all",
      onByokError: (e) => errors.push(e),
    });
    expect(r2.intent).toBe("digest");
    expect(r2.usedByok).toBe(false);
    expect(errors).toHaveLength(2);
  });
});

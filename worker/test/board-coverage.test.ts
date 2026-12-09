import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { detectCompanyFromUrl } from "../src/chat.js";

interface Entry {
  name: string;
  slug?: string;
  board_type: string;
  config?: { host?: string; site?: string };
}

const companies = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../companies.json", import.meta.url)), "utf8")
) as { companies: Entry[] };

// Representative careers/board URL per configured board type. Fixed-endpoint
// fetchers (amazon/microsoft/netflix/google/apple-web/meta-web/jetbrains-web)
// scrape one hardcoded site, so the company slug comes from the domain.
function representativeUrl(c: Entry): { url: string; expectSlug: string } | null {
  const slug = c.slug ?? "";
  switch (c.board_type) {
    case "greenhouse":
      return { url: `https://boards.greenhouse.io/${slug}`, expectSlug: slug };
    case "ashby":
      return { url: `https://boards.ashbyhq.com/${slug}`, expectSlug: slug };
    case "lever":
      return { url: `https://jobs.lever.co/${slug}`, expectSlug: slug };
    case "smartrecruiters":
      return { url: `https://jobs.smartrecruiters.com/${slug}`, expectSlug: slug };
    case "workday":
      if (!c.config?.host || !c.config.site) return null;
      return { url: `https://${c.config.host}/en-US/${c.config.site}`, expectSlug: c.config.host };
    case "amazon":
      return { url: "https://www.amazon.jobs/en/search", expectSlug: "amazon" };
    case "microsoft":
    case "microsoft-web":
      return { url: "https://careers.microsoft.com/vacancies", expectSlug: "microsoft" };
    case "netflix":
      return { url: "https://explore.jobs.netflix.net/jobs", expectSlug: "netflix" };
    case "google":
      return { url: "https://www.google.com/about/careers/applications/", expectSlug: "google" };
    case "apple-web":
      return { url: "https://jobs.apple.com/en-us/search", expectSlug: "apple" };
    case "meta-web":
      return { url: "https://www.metacareers.com/jobs/", expectSlug: "meta" };
    case "jetbrains-web":
      return { url: "https://www.jetbrains.com/careers/jobs/", expectSlug: "jetbrains" };
    default:
      return null;
  }
}

const fetchable = companies.companies
  .map((c) => ({ c, rep: representativeUrl(c) }))
  .filter((x) => x.rep !== null);

describe("board URL coverage for every fetchable company in companies.json", () => {
  it("covers all fetchable companies", () => {
    const unfetchable = new Set(["atlassian", "links-only", "needs-browser", "workable", "json-api", "browser"]);
    const fetchableTypes = new Set(companies.companies.map((c) => c.board_type).filter((t) => !unfetchable.has(t)));
    const coveredTypes = new Set(fetchable.map((x) => x.c.board_type));
    expect([...fetchableTypes].filter((t) => !coveredTypes.has(t))).toEqual([]);
  });

  it.each(fetchable.map(({ c, rep }) => [c.name, rep!.url, rep!.expectSlug] as const))(
    "%s: %s",
    (_name, url, expectSlug) => {
      const d = detectCompanyFromUrl(url);
      expect(d).not.toBeNull();
      expect(d!.supported).toBe(true);
      expect(d!.slug).toBe(expectSlug.toLowerCase());
      expect(d!.name.length).toBeGreaterThan(0);
    }
  );
});

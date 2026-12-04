import { describe, expect, it } from "vitest";
import { resolveLocation, tierFor } from "../src/countries.js";

const cases: [string, string | null][] = [
  // Non-European locations previously misclassified.
  ["Kyiv, Ukraine", "UA"],
  ["Milwaukee, WI", null],
  ["Fukuoka, Japan", null],
  ["Sydney, New South Wales", null],
  ["Sydney, NSW, Australia", null],
  ["Jersey City, New Jersey", null],
  ["Jersey City, NJ", null],
  ["Cambridge, MA", null],
  ["London, Ontario, Canada", null],
  ["London, ON", null],
  ["Dublin, CA", null],
  ["Dublin, Ohio", null],
  ["Holland, MI", null],
  ["Birmingham, AL", null],
  ["Paris, TX", null],
  ["Amsterdam, NY", null],
  ["Wilmington, DE", null],
  ["Boston, Massachusetts, United States", null],
  ["New York, USA", null],
  ["San Francisco, US", null],
  ["Toronto, Canada", null],
  ["Tel Aviv, Israel", null],
  ["Istanbul, Turkey", null],
  ["Bangalore, India", null],
  ["Singapore", null],
  ["Remote - US", null],
  ["New Haven, New England", null],
  ["Halifax, Nova Scotia", null],
  // Typo fix.
  ["Belgrade", "RS"],
  ["Belgrade, Serbia", "RS"],
  // ISO-2 / ISO-3 codes.
  ["Sintra, pt", "PT"],
  ["Dublin, IE", "IE"],
  ["Cork, IRL", "IE"],
  ["Lisbon, PRT", "PT"],
  ["Manchester, UK", "GB"],
  ["Madrid, ES", "ES"],
  ["Munich, DE", "DE"], // DE is Germany or Delaware: resolved by the city
  ["Amsterdam, NL", "NL"], // NL is Netherlands or Newfoundland
  ["Bratislava, SK", "SK"],
  ["Toronto, CAN", null],
  ["Seattle, WA, USA", null],
  // European positives.
  ["Lisbon, Portugal", "PT"],
  ["Lisboa", "PT"],
  ["Porto", "PT"],
  ["Munich, Germany", "DE"],
  ["München", "DE"],
  ["Paris, France", "FR"],
  ["Paris", "FR"],
  ["Zürich", "CH"],
  ["Zurich, Switzerland", "CH"],
  ["Kraków, Poland", "PL"],
  ["London, United Kingdom", "GB"],
  ["London", "GB"],
  ["Cambridge", "GB"],
  ["Cambridge, England", "GB"],
  ["Belfast, Northern Ireland", "GB"],
  ["Dublin, Ireland", "IE"],
  ["Amsterdam, Netherlands", "NL"],
  ["Jersey", "JE"],
  ["St Helier, Jersey", "JE"],
  ["Remote, Portugal", "PT"],
  ["Portugal - Remote", "PT"],
  ["Barcelona, Catalonia, Spain", "ES"],
  ["Kyiv", null], // not in the city list, no country -> unknown
  // Multi-location (";"-joined): first European segment wins.
  ["New York, NY; London, United Kingdom", "GB"],
  ["Dublin, CA; Dublin, Ireland", "IE"],
  ["Paris; Paris, France", "FR"],
  // Unknown.
  ["Remote", null],
  ["", null],
];

describe("resolveLocation", () => {
  it.each(cases)("%s -> %s", (input, expected) => {
    const geo = resolveLocation(input);
    expect(geo.country).toBe(expected);
    expect(geo.remote).toBe(false);
  });

  it.each([
    "Remote - Europe",
    "Remote (Europe)",
    "Remote, EMEA",
    "Europe (Remote)",
    "Anywhere in Europe",
  ])("%s -> remote-eu", (input) => {
    expect(resolveLocation(input)).toEqual({ country: "remote-eu", remote: true });
  });
});

describe("tierFor", () => {
  it("tiers resolved countries", () => {
    expect(tierFor("PT")).toBe("A");
    expect(tierFor("remote-eu")).toBe("A");
    expect(tierFor("GB")).toBe("B");
    expect(tierFor("RS")).toBe("C");
    expect(tierFor(null)).toBeNull();
  });
});

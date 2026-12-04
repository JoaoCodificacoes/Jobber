import { describe, it, expect } from "vitest";
import { mapPosting, listLocation, isMultiLocationPlaceholder, detailLocation } from "../src/fetchers/workday.js";

describe("workday mapping", () => {
  it("uses locationsText from the CXS list response", () => {
    const p = { title: " SWE ", externalPath: "/job/Munich/SWE_R1", locationsText: "Germany, Munich", bulletFields: ["R1"] };
    const j = mapPosting(p, "nvidia.wd5.myworkdayjobs.com", "Site");
    expect(j.locationText).toBe("Germany, Munich");
    expect(j.title).toBe("SWE");
    expect(j.url).toBe("https://nvidia.wd5.myworkdayjobs.com/en-US/Site/job/Munich/SWE_R1");
  });
  it("tolerates legacy shapes", () => {
    expect(listLocation({ locations: [{ name: "Paris" }, { name: "Lyon" }] })).toBe("Paris, Lyon");
    expect(listLocation({ bulletFields: { locations: ["Berlin"] } })).toBe("Berlin");
    expect(listLocation({ bulletFields: ["R1"] })).toBe("");
  });
  it("detects placeholders and maps detail", () => {
    expect(isMultiLocationPlaceholder("2 Locations")).toBe(true);
    expect(isMultiLocationPlaceholder("1 Location")).toBe(true);
    expect(isMultiLocationPlaceholder("Germany, Munich")).toBe(false);
    const d = { jobPostingInfo: { location: "Munich, Germany", additionalLocations: ["Paris, France"] } };
    expect(detailLocation(d)).toBe("Munich, Germany, Paris, France");
    expect(mapPosting({ externalPath: "/x", locationsText: "2 Locations" }, "h", "s", detailLocation(d)).locationText).toContain("Paris");
  });
});

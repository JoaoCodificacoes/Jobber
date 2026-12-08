import { describe, it, expect } from "vitest";
import { classifyCategories, isSoftwareEngineeringRole, CATEGORIES_VERSION } from "../src/categories.js";
import { normalizeRaw } from "../src/normalize.js";
import { persistJob } from "../src/jobs.js";

describe("isSoftwareEngineeringRole", () => {
  const sweTitles = [
    "Software Engineer",
    "Software Engineer, Payments Core",
    "Senior Software Developer",
    "Junior SWE",
    "Backend Engineer",
    "Frontend Platform Engineer",
    "Full-Stack Product Engineer",
    "Full Stack Developer",
    "Systems Engineer, Edge Runtime",
    "Distributed Systems Engineer",
    "Platform Engineer",
    "Infrastructure Software Engineer",
    "Cloud Engineer",
    "DevOps Engineer",
    "Site Reliability Engineer",
    "SRE — Core Infrastructure",
    "Applied AI Engineer, Inference",
    "Machine Learning Engineer",
    "ML Engineer",
    "NLP Engineer",
    "Computer Vision Engineer",
    "Data Engineer",
    "Security Engineer",
    "AppSec Engineer",
    "Mobile Engineer (iOS)",
    "Android Engineer",
    "Embedded Software Engineer",
    "Firmware Engineer",
    "Engineering Manager, Core",
    "Tech Lead — Payments",
    "Staff Engineer, Storage",
    "Principal Engineer",
    "Research Engineer",
    "Rust Engineer",
    "Go Developer",
    "Robotics Software Engineer",
    "Software Engineer, Finance Systems",
    "Frontend Engineer, Design Systems",
  ];

  const nonSweTitles = [
    "",
    "Sales Engineer",
    "Senior Sales Engineer",
    "Solutions Engineer",
    "Pre-Sales Engineer",
    "Customer Engineer",
    "Customer Support Engineer",
    "Support Engineer",
    "Technical Support Engineer",
    "Field Service Engineer",
    "Mechanical Engineer",
    "Senior Mechanical Engineer",
    "Civil Engineer",
    "Chemical Engineer",
    "Electrical Engineer",
    "Industrial Engineer",
    "Manufacturing Engineer",
    "Structural Engineer",
    "Robotics-Mechanical Engineer",
    "Hardware Validation Engineer",
    "Process Engineer",
    "Technical Recruiter",
    "Account Executive",
    "Marketing Manager",
    "Legal Counsel",
    "HR Business Partner",
    "Finance Manager",
    "Product Designer",
    "UX Designer",
    "Product Manager",
    "Senior Product Manager",
    "Receptionist",
    "Data Analyst",
    "Solutions Architect",
  ];

  it.each(sweTitles)("includes SWE role: %s", (title) => {
    expect(isSoftwareEngineeringRole(title)).toBe(true);
  });

  it.each(nonSweTitles)("excludes non-SWE role: %s", (title) => {
    expect(isSoftwareEngineeringRole(title)).toBe(false);
  });
});

describe("normalizeRaw SWE gate", () => {
  it("drops non-SWE European roles at ingestion", async () => {
    const dropped = await normalizeRaw("greenhouse", "stripe", "Stripe", {
      externalId: "1",
      title: "Sales Engineer, EMEA",
      locationText: "Dublin, Ireland",
      url: "https://example.com/1",
    });
    expect(dropped).toBeNull();
  });

  it("keeps SWE European roles at ingestion", async () => {
    const kept = await normalizeRaw("greenhouse", "stripe", "Stripe", {
      externalId: "2",
      title: "Software Engineer, Payments Core",
      locationText: "Dublin, Ireland",
      url: "https://example.com/2",
    });
    expect(kept).not.toBeNull();
    expect(kept?.categories).toContain("Engineering");
    expect(kept?.categories).toContain("Payments");
  });
});

describe("categories versioning", () => {
  it("returns [] for no match and has a positive version", () => {
    expect(classifyCategories("Receptionist", "Acme")).toEqual([]);
    expect(classifyCategories("Sales Engineer", "Acme")).not.toContain("Engineering");
    expect(CATEGORIES_VERSION).toBeGreaterThanOrEqual(2);
  });

  it("persistJob writes current version on insert and update", async () => {
    const calls: { sql: string; args: unknown[] }[] = [];
    const mk = (first: unknown) => ({
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            calls.push({ sql, args });
            return { first: async () => first, run: async () => ({}) };
          },
        };
      },
    });
    const job: any = { board: "b:x", jobId: "1", url: "u", title: "t", country: "PT", city: "L", tier: "A", level: null, categories: [], repostHash: "h" };
    await persistJob(mk(null) as any, job, 1, { seen: 0, newCount: 0, updated: 0 });
    await persistJob(mk({ repost_hash: "h" }) as any, job, 1, { seen: 0, newCount: 0, updated: 0 });
    const writes = calls.filter((c) => /^\s*(INSERT|UPDATE)/.test(c.sql));
    expect(writes).toHaveLength(2);
    for (const w of writes) {
      expect(w.sql).toContain("categories_version");
      expect(w.args).toContain(CATEGORIES_VERSION);
    }
  });
});

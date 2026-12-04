import { describe, expect, it } from "vitest";
import { classifyLevel } from "../src/levels";

const cases: [string, "junior" | "mid" | "senior"][] = [
  ["Software Engineer", "mid"],
  ["Sr. Software Engineer", "senior"],
  ["Sr Engineer", "senior"],
  ["Snr Developer", "senior"],
  ["Senior Backend Engineer", "senior"],
  ["Staff Engineer", "senior"],
  ["Principal Engineer", "senior"],
  ["Engineering Manager", "senior"],
  ["Head of Data", "senior"],
  ["VP Engineering", "senior"],
  ["Tech Lead", "senior"],
  ["Team Lead, Payments", "senior"],
  ["Lead Engineer", "senior"],
  ["Lead Developer", "senior"],
  ["Lead Generation Specialist", "mid"],
  ["Lead Qualification Analyst", "mid"],
  ["Engineer I", "mid"],
  ["Engineer II", "mid"],
  ["Engineer III", "senior"],
  ["Software Engineer IV", "senior"],
  ["Software Engineer L4", "mid"],
  ["Software Engineer L5", "senior"],
  ["Junior Developer", "junior"],
  ["Jr. Developer", "junior"],
  ["Graduate Software Engineer", "junior"],
  ["Software Engineering Intern", "junior"],
  ["Associate Engineer", "junior"],
];

describe("classifyLevel", () => {
  it.each(cases)("%s -> %s", (title, expected) => {
    expect(classifyLevel(title)).toBe(expected);
  });
});

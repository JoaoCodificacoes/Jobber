import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { layoutText, repairGlyphs, extractPdfLayoutText, type PdfPage } from "../src/cv/pdftext.js";
import { applyPlacements, findMissingLines } from "../src/cv/completeness.js";
import { docText, docToFacts, factsToDoc, renderDocHtml, sanitizeDoc, tailorDoc, type CvDoc } from "../src/cv/doc.js";
import { honestyCorpus, mergeAssist, scopeJson, unsupportedReason } from "../src/cv/assist.js";
import { buildPrompt } from "../src/draft.js";

// The fixture is a real Jake's Resume (test/fixtures/jakes-resume.tex, pdflatex)
// for a fictional person.
const FIXTURE = new URL("./fixtures/jakes-resume.pdf", import.meta.url);

async function fixtureText(): Promise<string> {
  const b = readFileSync(FIXTURE);
  return await extractPdfLayoutText(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
}

// What the extractor should return for the fixture (all of it).
const FULL_FACTS = {
  name: "Marta Silva",
  contact: { email: "marta@example.com", phone: "+351 912 345 678", links: ["https://linkedin.com/in/marta-silva-dev", "github.com/martasilva"] },
  section_order: ["education", "experience", "projects", "Certifications & Awards", "skills"],
  education: [
    { school: "Instituto Superior Técnico", location: "Lisbon, Portugal", degree: "MSc in Computer Science and Engineering", dates: "Sep. 2019 – Jul. 2021", bullets: ["Thesis: Low-latency consensus for geo-replicated key-value stores (grade 19/20)"] },
    { school: "Universidade do Porto", location: "Porto, Portugal", degree: "BSc in Informatics Engineering", dates: "Sep. 2016 – Jul. 2019", bullets: [] },
  ],
  experience: [
    {
      role: "Senior Backend Engineer", company: "Feedzai", location: "Lisbon, Portugal", dates: "Mar. 2023 – Present", stack: ["Kafka Streams", "Java", "PostgreSQL", "Kubernetes"],
      bullets: [
        "Led the migration of the fraud scoring pipeline from batch Spark jobs to Kafka Streams, cutting p99 decision latency from 900 ms to 120 ms across 40+ bank clients",
        "Designed an idempotent event-sourcing layer in Java 21 and PostgreSQL handling 18k transactions per second at peak",
        "Mentored 4 engineers and ran the backend guild’s monthly design reviews",
        "Reduced cloud spend by 31% by right-sizing Kubernetes node pools and introducing autoscaling on queue depth",
      ],
    },
    {
      role: "Software Engineer", company: "OutSystems", location: "Braga, Portugal", dates: "Aug. 2021 – Feb. 2023", stack: ["C#", ".NET", "Pact"],
      bullets: [
        "Built the deployment orchestrator for the low-code platform in C# and .NET 6, used by 2,000+ enterprise customers",
        "Introduced contract testing with Pact, eliminating a class of cross-service regressions",
        "On-call for the platform runtime; authored 12 runbooks",
      ],
    },
    { role: "Software Engineering Intern", company: "Talkdesk", location: "Porto, Portugal", dates: "Jun. 2020 – Sep. 2020", stack: ["Elasticsearch"], bullets: ["Prototyped real-time call transcription search with Elasticsearch"] },
  ],
  projects: [
    { name: "Raftlite", stack: ["Go", "gRPC", "Jepsen"], dates: "2021 – Present", bullets: ["Educational Raft implementation with linearizability tests; 1.2k GitHub stars", "Fault-injection harness reproducing 6 published consensus bugs"] },
    { name: "tinyledger", stack: ["Rust", "SQLite"], dates: "2022", bullets: ["Double-entry bookkeeping CLI with property-based tests"] },
  ],
  skills: {
    Languages: ["Java", "Go", "Rust", "C#", "Python", "SQL"],
    Frameworks: ["Spring Boot", "Kafka Streams", ".NET", "gRPC"],
    "Developer Tools": ["Kubernetes", "Terraform", "Docker", "PostgreSQL", "Elasticsearch", "Git"],
    Practices: ["Event sourcing", "Contract testing", "Chaos engineering"],
  },
  extra_sections: [
    { heading: "Certifications & Awards", entries: [], lines: ["AWS Certified Solutions Architect – Associate (2022)", "1st place, Feedzai Internal Hackathon (2024)", "Languages: Portuguese (native), English (C2), Spanish (B1)"] },
  ],
};

// What the OLD extraction schema produced: no education bullets, no project
// dates, skills forced into 4 groups, and no home for certifications/awards.
function oldStyleFacts(): Record<string, unknown> {
  const f = JSON.parse(JSON.stringify(FULL_FACTS)) as Record<string, unknown>;
  for (const e of f.education as Record<string, unknown>[]) e.bullets = [];
  delete f.extra_sections;
  delete f.section_order;
  return f;
}

describe("PDF layout text (Jake's Resume fixture)", () => {
  it("keeps every line, rejoins wrapped bullets, inlines hidden links, repairs accents", async () => {
    const text = await fixtureText();
    const lines = text.split("\n");
    expect(lines[0]).toBe("Marta Silva");
    expect(lines[1]).toContain("LinkedIn (https://linkedin.com/in/marta-silva-dev)");
    expect(text).toContain("Instituto Superior Técnico\tLisbon, Portugal");
    // A bullet that wraps onto two lines in the PDF is one line here.
    expect(lines).toContain(
      "• Led the migration of the fraud scoring pipeline from batch Spark jobs to Kafka Streams, cutting p99 decision latency from 900 ms to 120 ms across 40+ bank clients"
    );
    expect(lines.filter((l) => l.startsWith("• "))).toHaveLength(12);
    expect(text).toContain("Raftlite | Go, gRPC, Jepsen\t2021 – Present");
    expect(text).toContain("Languages: Portuguese (native), English (C2), Spanish (B1)");
    expect(text).toContain("Developer Tools: Kubernetes, Terraform, Docker, PostgreSQL, Elasticsearch, Git");
  });

  it("re-reads a CV Jobber exported (Chromium PDF) without losing a line", async () => {
    const b = readFileSync(new URL("./fixtures/jobber-export.pdf", import.meta.url));
    const text = await extractPdfLayoutText(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    expect(text).toContain("EDUCATION");
    expect(text).toContain("CERTIFICATIONS & AWARDS");
    expect(findMissingLines(text, FULL_FACTS).missing).toEqual([]);
  });

  it("repairs TeX spacing accents and ligatures", () => {
    expect(repairGlyphs("T´ecnico Jos´e Gon¸calves ﬁnance")).toBe("Técnico José Gonçalves finance");
  });

  it("separates a large name from the small contact line below it", () => {
    const page: PdfPage = {
      items: [
        { str: "Ada Lovelace", x: 200, y: 800, width: 150, fontSize: 25 },
        { str: "ada@example.com", x: 210, y: 786, width: 90, fontSize: 10 },
      ],
      links: [],
    };
    expect(layoutText([page]).split("\n")).toEqual(["Ada Lovelace", "ada@example.com"]);
  });
});

describe("parse completeness", () => {
  it("flags exactly what the old schema dropped from the fixture", async () => {
    const text = await fixtureText();
    const { missing } = findMissingLines(text, oldStyleFacts());
    expect(missing).toEqual([
      "• Thesis: Low-latency consensus for geo-replicated key-value stores (grade 19/20)",
      "AWS Certified Solutions Architect – Associate (2022)",
      "1st place, Feedzai Internal Hackathon (2024)",
      "Languages: Portuguese (native), English (C2), Spanish (B1)",
    ]);
  });

  it("finds nothing missing when the parse is complete", async () => {
    expect(findMissingLines(await fixtureText(), FULL_FACTS).missing).toEqual([]);
  });

  it("flags a summarized bullet that lost its numbers", () => {
    const facts = { name: "A", experience: [{ role: "Eng", bullets: ["Cut latency a lot across bank clients"] }] };
    expect(findMissingLines("• Cut latency from 900 ms to 120 ms across 40+ bank clients", facts).missing).toHaveLength(1);
  });

  it("places lines verbatim and never lets 'skip' swallow content", () => {
    const facts = oldStyleFacts();
    const missing = ["• Thesis: Low-latency consensus (grade 19/20)", "AWS Certified Solutions Architect (2022)", "Page 1 of 2", "A long real line that the model wrongly wants to skip entirely"];
    const left = applyPlacements(facts, missing, [
      { line: 1, target: "education:0" },
      { line: 2, target: "new:Certifications & Awards" },
      { line: 3, target: "skip" },
      { line: 4, target: "skip" },
    ]);
    expect((facts.education as { bullets: string[] }[])[0].bullets).toEqual(["Thesis: Low-latency consensus (grade 19/20)"]);
    expect(facts.extra_sections).toEqual([{ heading: "Certifications & Awards", entries: [], lines: ["AWS Certified Solutions Architect (2022)"] }]);
    expect(left).toEqual(["A long real line that the model wrongly wants to skip entirely"]);
  });
});

describe("CV document", () => {
  it("keeps the CV's own section order and every section, in Jake's layout", () => {
    const doc = factsToDoc(FULL_FACTS);
    expect(doc.sections.map((s) => s.heading)).toEqual(["Education", "Experience", "Projects", "Certifications & Awards", "Technical Skills"]);
    const edu = doc.sections[0].entries![0];
    // \resumeSubheading{school}{location}{degree}{dates}
    expect([edu.title, edu.right, edu.sub, edu.subRight]).toEqual(["Instituto Superior Técnico", "Lisbon, Portugal", "MSc in Computer Science and Engineering", "Sep. 2019 – Jul. 2021"]);
    const html = renderDocHtml(doc);
    expect(html).toContain('<a href="https://linkedin.com/in/marta-silva-dev">linkedin.com/in/marta-silva-dev</a>');
    expect(html).toContain('<a href="https://github.com/martasilva">github.com/martasilva</a>');
    expect(html).toContain("<b>Developer Tools</b>: Kubernetes, Terraform");
    expect(html).toContain("@page{size:A4;");
  });

  it("prints small caps as real capitals so PDF text extraction keeps the headings", () => {
    const html = renderDocHtml(factsToDoc(FULL_FACTS));
    expect(html).toContain('<h2 class="jr-h">E<span class="jr-sc">DUCATION</span></h2>');
    expect(html).toContain('C<span class="jr-sc">ERTIFICATIONS</span> &amp; A<span class="jr-sc">WARDS</span>');
    // Chromium synthesizes font-variant small caps; pdf.js reads those glyphs as "".
    const printed = html.replace(/\.jr-h\.cv-ed\{[^}]*\}/, "");
    expect(printed).not.toMatch(/font-variant:\s*small-caps/);
  });

  it("round-trips doc -> facts -> doc without losing text", () => {
    const doc = factsToDoc(FULL_FACTS);
    const back = factsToDoc(docToFacts(doc, { level: { years: 5 } }));
    expect(docText(back)).toBe(docText(doc));
    expect(docToFacts(doc, { level: { years: 5 } }).level).toEqual({ years: 5 });
  });

  it("edits to the doc reach the facts other modules read", () => {
    const doc = factsToDoc(FULL_FACTS);
    doc.sections.find((s) => s.kind === "experience")!.entries![0].bullets.push("Shipped a new thing");
    const facts = docToFacts(doc, FULL_FACTS);
    expect((facts.experience as { bullets: string[]; stack: string[] }[])[0].bullets).toContain("Shipped a new thing");
    expect((facts.experience as { stack: string[] }[])[0].stack).toContain("Kafka Streams");
  });

  it("sanitizeDoc drops junk, clips sizes, and dedupes ids", () => {
    const doc = sanitizeDoc({
      name: "A\u0000B",
      contact: ["x", 3, null],
      evil: true,
      sections: [
        { id: "s", kind: "nope", heading: "X", entries: [{ id: "e", title: "t", bullets: ["b", 5, "x".repeat(5000)] }] },
        { id: "s", kind: "skills", heading: "Skills", groups: [{ group: "G", items: ["a", ""] }] },
      ],
    })!;
    expect(doc.name).toBe("AB");
    expect(doc.contact).toEqual(["x", "3"]);
    expect(doc.sections[0].kind).toBe("other");
    expect(doc.sections[0].entries![0].bullets[2]).toHaveLength(2000);
    expect(doc.sections[1].id).not.toBe("s");
    expect(doc.sections[1].groups).toEqual([{ group: "G", items: ["a"] }]);
    expect(sanitizeDoc("nope")).toBeNull();
  });

  it("tailorDoc adds a summary on top and reorders skills without touching the base", () => {
    const base = factsToDoc(FULL_FACTS);
    const draft = tailorDoc(base, { summary: "Backend engineer.", skillsOrder: ["Go", "Rust"] });
    expect(draft.sections[0]).toMatchObject({ kind: "summary", text: "Backend engineer." });
    expect(draft.sections.find((s) => s.kind === "skills")!.groups![0].items.slice(0, 3)).toEqual(["Go", "Rust", "Java"]);
    expect(base.sections[0].kind).toBe("education");
  });
});

describe("lighter tailoring prompt", () => {
  const JD = `${"We are hiring a backend engineer to build payment and fraud systems with Java, Kafka and Kubernetes. ".repeat(30)}`;

  it("sends a compact brief instead of the whole CV + 2.5k of JD", () => {
    const doc = factsToDoc(FULL_FACTS);
    const job = { company: "Adyen", title: "Senior Backend Engineer", location: "Amsterdam NL", description: JD, requirements: ["Java", "Kafka", "Kubernetes", "payments"] };
    const { user } = buildPrompt(doc, job);
    const old = `Job: ${job.title} at ${job.company} (${job.location})\nJob description: ${JD.slice(0, 2500)}\n\nFacts:\n${JSON.stringify(FULL_FACTS)}`;
    expect(user.length).toBeLessThan(old.length * 0.4);
    expect(user).toContain("What the job asks for: Java; Kafka; Kubernetes; payments");
    expect(user).toContain("Kafka Streams, cutting p99 decision latency");
    expect(user).not.toContain("Double-entry bookkeeping"); // irrelevant to this job
    expect(user).toContain("Skills: Java, Go, Rust");
  });

  it("falls back to a short JD excerpt when the job has no scored requirements", () => {
    const { user } = buildPrompt(factsToDoc(FULL_FACTS), { company: "X", title: "Engineer", location: "EU", description: JD });
    expect(user).toMatch(/Job description \(excerpt\): .{1000,1200}\n/);
  });
});

describe("AI edit proposals", () => {
  const base = (): CvDoc => factsToDoc(FULL_FACTS);
  const corpus = honestyCorpus(base());
  const expId = base().sections.find((s) => s.kind === "experience")!.id;

  it("applies an honest bullet rewrite inside the scope", () => {
    const reply = JSON.stringify({
      sections: [{ id: expId, entries: [{ id: "exp1", bullets: ["Introduced Pact contract testing, eliminating cross-service regressions", "Built the deployment orchestrator in C# and .NET 6 for 2,000+ enterprise customers"] }] }],
      note: "Tightened OutSystems bullets.",
    });
    const res = mergeAssist(base(), expId, reply, corpus);
    expect(res.rejected).toEqual([]);
    expect(res.changes).toHaveLength(1);
    expect(res.changes[0]).toMatchObject({ entryId: "exp1", field: "bullets" });
    expect(res.doc.sections.find((s) => s.id === expId)!.entries![1].bullets[0]).toMatch(/^Introduced Pact/);
    // Titles/companies/dates are never model-written.
    expect(res.doc.sections.find((s) => s.id === expId)!.entries![1].sub).toBe("OutSystems");
  });

  it("rejects invented numbers and tools, and never adds skills", () => {
    const skillsId = base().sections.find((s) => s.kind === "skills")!.id;
    const reply = JSON.stringify({
      sections: [
        { id: expId, entries: [{ id: "exp0", bullets: ["Cut latency by 95% for 300 banks"] }, { id: "exp2", bullets: ["Prototyped call search with Elasticsearch and MongoDB"] }] },
        { id: skillsId, groups: [{ group: "Languages", items: ["Go", "Java", "Haskell"] }] },
      ],
    });
    const res = mergeAssist(base(), null, reply, corpus);
    expect(res.rejected.join("\n")).toMatch(/"95"/);
    expect(res.rejected.join("\n")).toMatch(/MongoDB/);
    expect(res.rejected.join("\n")).toMatch(/cannot add "Haskell"/);
    // The honest part of the skills change (reorder + drop) still applies.
    expect(res.doc.sections.find((s) => s.id === skillsId)!.groups![0].items).toEqual(["Go", "Java"]);
    expect(res.doc.sections.find((s) => s.id === expId)!.entries![0].bullets).toEqual(base().sections.find((s) => s.id === expId)!.entries![0].bullets);
  });

  it("ignores sections outside the requested scope", () => {
    const eduId = base().sections.find((s) => s.kind === "education")!.id;
    const reply = JSON.stringify({ sections: [{ id: eduId, entries: [{ id: "edu1", bullets: ["Graduated"] }] }] });
    expect(mergeAssist(base(), expId, reply, corpus).changes).toEqual([]);
  });

  it("only shows the model the scoped section", () => {
    const json = scopeJson(base(), expId);
    expect(json).toContain("Feedzai");
    expect(json).not.toContain("Raftlite");
  });

  it("unsupportedReason accepts numbers already on the CV in another format", () => {
    expect(unsupportedReason("Served 2000+ customers", corpus)).toBeNull();
    expect(unsupportedReason("Worked with Kubernetes and PostgreSQL", corpus)).toBeNull();
    expect(unsupportedReason("Worked with DynamoDB", corpus)).toMatch(/DynamoDB/);
    // Plain capitalised names count too, unless they start a sentence.
    expect(unsupportedReason("Built the orchestrator, deployed on AWS Lambda", corpus)).toMatch(/Lambda/);
    expect(unsupportedReason("Shipped it. Then mentored 4 engineers at Feedzai", corpus)).toBeNull();
  });
});

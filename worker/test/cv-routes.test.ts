// End-to-end over the real routes with an in-memory D1: upload -> one parse
// -> stored document -> edit -> AI proposal -> tailored draft -> draft edit.
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { FakeD1 } from "./fake-d1";

const CV_TEXT = [
  "Ada Lovelace",
  "ada@example.com | LinkedIn (https://linkedin.com/in/ada)",
  "Experience",
  "Analyst\tJan. 1842 – Present",
  "Babbage Engines\tLondon, UK",
  "• Wrote the first published algorithm for the Analytical Engine",
  "• Translated and annotated Menabrea's paper, tripling its length",
  "Awards",
  "Royal Society Medal (1843)",
  "Technical Skills",
  "Languages: Notes, Bernoulli numbers",
].join("\n");

function env(replies: string[], log: { system: string; user: string }[] = []) {
  const DB = FakeD1.withSchema();
  return {
    DB,
    DIGEST_TOKEN: "t",
    AI: {
      async run(_m: string, req: { messages: { role: string; content: string }[] }) {
        log.push({ system: req.messages[0].content, user: req.messages[1].content });
        return { response: replies.shift() ?? "{}" };
      },
    },
    ASSETS: { fetch: async () => new Response("nope", { status: 404 }) },
  } as never as Parameters<typeof worker.fetch>[1] & { DB: FakeD1 };
}

const call = (e: unknown, method: string, path: string, body?: unknown) =>
  worker.fetch(
    new Request(`https://x${path}`, {
      method,
      headers: { authorization: "Bearer t", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    e as never,
    {} as never
  );

const EXTRACTED = {
  name: "Ada Lovelace",
  contact: { email: "ada@example.com", links: ["https://linkedin.com/in/ada"] },
  section_order: ["experience", "skills"],
  experience: [{ role: "Analyst", company: "Babbage Engines", location: "London, UK", dates: "Jan. 1842 – Present", bullets: ["Wrote the first published algorithm for the Analytical Engine", "Translated and annotated Menabrea's paper, tripling its length"] }],
  skills: { Languages: ["Notes", "Bernoulli numbers"] },
};

describe("CV routes", () => {
  it("upload parses once, restores dropped sections, and serves the document", async () => {
    const e = env([JSON.stringify(EXTRACTED), '{"placements":[{"line":1,"target":"new:Awards"}]}']);
    const up = await call(e, "PUT", "/facts", { text: CV_TEXT });
    expect(up.status).toBe(200);
    const upJson = (await up.json()) as { report: { unplaced: string[]; repaired: number }; doc: { sections: { heading: string }[] } };
    expect(upJson.report).toMatchObject({ repaired: 1, unplaced: [] });
    expect(upJson.doc.sections.map((s) => s.heading)).toEqual(["Experience", "Awards", "Technical Skills"]);

    const got = (await (await call(e, "GET", "/cv")).json()) as { doc: { contact: string[]; sections: { heading: string; lines?: string[] }[] } };
    expect(got.doc.contact).toEqual(["ada@example.com", "https://linkedin.com/in/ada"]);
    expect(got.doc.sections.find((s) => s.heading === "Awards")!.lines).toEqual(["Royal Society Medal (1843)"]);
  });

  it("saving the document updates the facts drafts and scoring read", async () => {
    const e = env([JSON.stringify(EXTRACTED), "{}"]);
    await call(e, "PUT", "/facts", { text: CV_TEXT });
    const { doc } = (await (await call(e, "GET", "/cv")).json()) as { doc: { sections: { kind: string; entries?: { bullets: string[] }[] }[] } };
    doc.sections.find((s) => s.kind === "experience")!.entries![0].bullets.push("Designed a loop construct");
    expect((await call(e, "PUT", "/cv", { doc })).status).toBe(200);
    const facts = (await (await call(e, "GET", "/facts")).json()) as { facts: { experience: { bullets: string[] }[] } };
    expect(facts.facts.experience[0].bullets).toContain("Designed a loop construct");
    expect((await call(e, "PUT", "/cv", { doc: "junk" })).status).toBe(400);
  });

  it("AI help returns a validated proposal and saves nothing", async () => {
    const log: { system: string; user: string }[] = [];
    const e = env([JSON.stringify(EXTRACTED), "{}"], log);
    await call(e, "PUT", "/facts", { text: CV_TEXT });
    const before = await (await call(e, "GET", "/cv")).text();
    (e as unknown as { AI: { run: unknown } }).AI.run = async (_m: string, req: { messages: { content: string }[] }) => {
      log.push({ system: req.messages[0].content, user: req.messages[1].content });
      return {
        response: JSON.stringify({
          sections: [{ id: "experience", entries: [{ id: "exp0", bullets: ["Published the first algorithm for the Analytical Engine", "Cut costs by 40%"] }] }],
          note: "tightened",
        }),
      };
    };
    const res = await call(e, "POST", "/cv/ai", { instruction: "tighten", scope: "experience" });
    const json = (await res.json()) as { changes: unknown[]; rejected: string[] };
    expect(json.changes).toEqual([]);
    expect(json.rejected[0]).toMatch(/"40"/);
    expect(log.at(-1)!.user).toContain("Instruction: tighten");
    expect(log.at(-1)!.user).not.toContain("Bernoulli"); // scoped: only Experience is sent
    expect(await (await call(e, "GET", "/cv")).text()).toBe(before);
    expect((await call(e, "POST", "/cv/ai", { instruction: "x", scope: "nope" })).status).toBe(400);
  });

  it("drafts are documents: built once, served as JSON, editable, no HTML page", async () => {
    const log: { system: string; user: string }[] = [];
    const e = env([JSON.stringify(EXTRACTED), "{}", '{"summary":"Analyst who wrote the first algorithm.","skills_order":["Bernoulli numbers","Notes","Fortran"],"skills_promotions":[]}'], log);
    await call(e, "PUT", "/facts", { text: CV_TEXT });
    const db = (e as unknown as { DB: FakeD1 }).DB;
    db.sqlite.exec(`INSERT INTO companies (name, board_type, slug) VALUES ('Engines Ltd', 'greenhouse', 'engines');
      INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url, tier, title) VALUES ('greenhouse:engines', '1', 0, 0, 'h1', 'https://example.com/job', 'A', 'Algorithm Engineer');
      INSERT INTO job_descriptions (board, job_id, text, source, fetched_at) VALUES ('greenhouse:engines', '1', 'We need algorithms and numbers.', 'test', 0);`);

    const res = await call(e, "GET", "/draft/greenhouse%3Aengines%7C1");
    expect(res.headers.get("content-type")).toContain("application/json");
    const draft = (await res.json()) as { doc: { sections: { kind: string; text?: string; groups?: { items: string[] }[] }[] }; job: { company: string } };
    expect(draft.job.company).toBe("Engines Ltd");
    expect(draft.doc.sections[0]).toMatchObject({ kind: "summary", text: "Analyst who wrote the first algorithm." });
    // Unknown skills from the model are dropped; known ones move up.
    expect(draft.doc.sections.find((s) => s.kind === "skills")!.groups![0].items).toEqual(["Bernoulli numbers", "Notes"]);
    // Lighter prompt: no full facts JSON in the tailoring call.
    expect(log.at(-1)!.user).not.toContain('"experience"');
    expect((await call(e, "POST", "/draft/greenhouse%3Aengines%7C1?model=not%20a%20model")).status).toBe(400);

    const calls = log.length;
    draft.doc.sections[0].text = "Hand-edited summary.";
    const put = (await (await call(e, "PUT", "/draft/greenhouse%3Aengines%7C1", { doc: draft.doc })).json()) as { doc: { sections: { text?: string }[] } };
    expect(put.doc.sections[0].text).toBe("Hand-edited summary.");
    const again = (await (await call(e, "GET", "/draft/greenhouse%3Aengines%7C1")).json()) as { doc: { sections: { text?: string }[] } };
    expect(again.doc.sections[0].text).toBe("Hand-edited summary.");
    expect(log.length).toBe(calls); // served from storage, no AI
  });
});

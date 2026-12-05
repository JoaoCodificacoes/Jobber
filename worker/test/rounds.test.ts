import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeD1 } from "./fake-d1.js";
import {
  MAX_ATTEMPTS,
  commitDigest,
  createRound,
  finalOutcome,
  getRound,
  nextDigestWindow,
  recordCompanyOutcome,
} from "../src/rounds.js";
import worker from "../src/index.js";
import type { Env, ScrapeMessage } from "../src/types.js";

describe("finalOutcome", () => {
  it("counts success as done and quota skip as failed", () => {
    expect(finalOutcome("success", 1)).toBe("done");
    expect(finalOutcome("skipped", 1)).toBe("failed");
  });
  it("only counts an error as failed on the last attempt", () => {
    expect(MAX_ATTEMPTS).toBe(3);
    expect(finalOutcome("error", 1)).toBeNull();
    expect(finalOutcome("error", 2)).toBeNull();
    expect(finalOutcome("error", 3)).toBe("failed");
  });
});

describe("round accounting", () => {
  let db: FakeD1;
  beforeEach(() => {
    db = FakeD1.withSchema();
  });

  it("enqueues the digest exactly once, when the last company settles", async () => {
    const id = await createRound(db.asD1(), 1000, 3);
    const a = await recordCompanyOutcome(db.asD1(), id, 1, "done", 1001);
    expect(a).toMatchObject({ done: 1, failed: 0, expected: 3, enqueueDigest: false });
    const b = await recordCompanyOutcome(db.asD1(), id, 2, "failed", 1002);
    expect(b).toMatchObject({ done: 1, failed: 1, enqueueDigest: false });
    const c = await recordCompanyOutcome(db.asD1(), id, 3, "done", 1003);
    expect(c).toMatchObject({ done: 2, failed: 1, expected: 3, enqueueDigest: true });
    // A redelivered message for an already-settled company changes nothing.
    const again = await recordCompanyOutcome(db.asD1(), id, 3, "done", 1004);
    expect(again).toMatchObject({ done: 2, failed: 1, enqueueDigest: false });
    const round = await getRound(db.asD1(), id);
    expect(round?.digest_enqueued_at).toBe(1003);
  });

  it("does not double-count a redelivery before completion", async () => {
    const id = await createRound(db.asD1(), 1000, 2);
    await recordCompanyOutcome(db.asD1(), id, 1, "done", 1001);
    const dup = await recordCompanyOutcome(db.asD1(), id, 1, "done", 1002);
    expect(dup).toMatchObject({ done: 1, enqueueDigest: false });
  });

  it("keeps rounds independent", async () => {
    const r1 = await createRound(db.asD1(), 1000, 1);
    const r2 = await createRound(db.asD1(), 2000, 1);
    expect((await recordCompanyOutcome(db.asD1(), r2, 1, "done", 2001)).enqueueDigest).toBe(true);
    expect((await getRound(db.asD1(), r1))?.done).toBe(0);
  });

  it("stores at most one digest per profile per round", async () => {
    const id = await createRound(db.asD1(), 1000, 0);
    const d = { profileId: 1, roundId: id, createdAt: 1100, since: 0, until: 1100, markdown: "x" };
    expect(await commitDigest(db.asD1(), d)).toBe(true);
    expect(await commitDigest(db.asD1(), { ...d, markdown: "y" })).toBe(false);
    // another profile gets its own digest for the same round
    expect(await commitDigest(db.asD1(), { ...d, profileId: 2, markdown: "z" })).toBe(true);
    const rows = db.sqlite.prepare("SELECT profile_id, markdown FROM digests ORDER BY profile_id").all();
    expect(rows).toEqual([{ profile_id: 1, markdown: "x" }, { profile_id: 2, markdown: "z" }]);
  });

  it("chains windows per profile so each digest starts where that profile's previous ended", async () => {
    expect(await nextDigestWindow(db.asD1(), 1, 500)).toEqual({ since: 0, until: 500, first: true });
    // Legacy digest without until_at ends at its created_at.
    db.sqlite.prepare("INSERT INTO digests (profile_id, created_at, since, markdown) VALUES (1, 400, 0, 'legacy')").run();
    expect(await nextDigestWindow(db.asD1(), 1, 500)).toEqual({ since: 400, until: 500, first: false });
    // another profile is unaffected by profile 1's digests
    expect(await nextDigestWindow(db.asD1(), 2, 500)).toEqual({ since: 0, until: 500, first: true });
    await commitDigest(db.asD1(), { profileId: 1, roundId: null, createdAt: 500, since: 400, until: 500, markdown: "m" });
    expect(await nextDigestWindow(db.asD1(), 1, 900)).toEqual({ since: 500, until: 900, first: false });
    expect(await nextDigestWindow(db.asD1(), 2, 900)).toEqual({ since: 0, until: 900, first: true });
  });
});

// ---- End-to-end through scheduled() + queue() with a fake queue ----

interface Sent {
  body: ScrapeMessage;
  delaySeconds?: number;
}

function makeEnv(db: FakeD1): { env: Env; sent: Sent[] } {
  const sent: Sent[] = [];
  const queue = {
    async send(body: ScrapeMessage, opts?: { delaySeconds?: number }) {
      sent.push({ body, delaySeconds: opts?.delaySeconds });
    },
    async sendBatch(msgs: { body: ScrapeMessage }[]) {
      for (const m of msgs) sent.push({ body: m.body });
    },
  };
  const env = {
    DB: db.asD1(),
    SCRAPE_QUEUE: queue,
    DIGEST_TOKEN: "t",
    // The queue consumer reaches /admin/browser-scrape through the SELF
    // service binding; route it to global fetch so tests can stub it.
    SELF: { fetch: (input: unknown, init?: unknown) => (globalThis as { fetch: typeof fetch }).fetch(input as Request, init as RequestInit) },
  } as unknown as Env;
  return { env, sent };
}

async function deliver(env: Env, body: ScrapeMessage, attempts = 1): Promise<"ack" | "retry"> {
  let outcome: "ack" | "retry" = "retry";
  const message = {
    id: "m",
    timestamp: new Date(),
    body,
    attempts,
    ack() { outcome = "ack"; },
    retry() { outcome = "retry"; },
  };
  await worker.queue({ queue: "job-scrape", messages: [message] } as unknown as MessageBatch<ScrapeMessage>, env);
  return outcome;
}

describe("scheduled + queue", () => {
  let db: FakeD1;
  beforeEach(() => {
    db = FakeD1.withSchema();
    // id 1/2: board types with no fetcher -> processCompany succeeds with a note.
    // id 3: browser board -> self-fetch, which the stubbed fetch fails.
    db.sqlite.exec(`
      INSERT INTO companies (id, name, board_type, slug) VALUES
        (1, 'A', 'none', 'a'), (2, 'B', 'none', 'b'), (3, 'C', 'microsoft-web', 'c');
    `);
  });
  afterEach(() => vi.unstubAllGlobals());

  function digestCount(): number {
    return (db.sqlite.prepare("SELECT COUNT(*) AS n FROM digests").get() as { n: number }).n;
  }

  it("builds the digest only after the slow/retried company reaches a final outcome", async () => {
    vi.stubGlobal("fetch", async () => new Response("boom", { status: 500 }));
    const { env, sent } = makeEnv(db);
    await worker.scheduled({} as ScheduledEvent, env, {} as ExecutionContext);

    const fallback = sent.find((s) => s.body.type === "digest");
    expect(fallback?.body.fallback).toBe(true);
    expect(fallback?.delaySeconds).toBeGreaterThan(0);
    const companies = sent.filter((s) => s.body.type === "company");
    expect(companies).toHaveLength(3);
    const roundId = companies[0].body.roundId!;
    sent.length = 0;

    expect(await deliver(env, companies[0].body)).toBe("ack");
    expect(await deliver(env, companies[1].body)).toBe("ack");
    // Company 3 fails twice: retried, not yet counted -> no digest enqueued.
    expect(await deliver(env, companies[2].body, 1)).toBe("retry");
    expect(await deliver(env, companies[2].body, 2)).toBe("retry");
    expect(sent).toHaveLength(0);
    expect((await getRound(db.asD1(), roundId))).toMatchObject({ done: 2, failed: 0 });
    // Final attempt fails -> counted as failed -> the round completes.
    expect(await deliver(env, companies[2].body, 3)).toBe("retry");
    expect(sent).toEqual([{ body: { type: "digest", roundId }, delaySeconds: undefined }]);

    expect(await deliver(env, sent[0].body)).toBe("ack");
    expect(digestCount()).toBe(1);
    const md = (db.sqlite.prepare("SELECT markdown, round_id FROM digests").get() as { markdown: string; round_id: number });
    expect(md.round_id).toBe(roundId);
    expect(md.markdown).toContain("1 of 3 companies failed");

    // The delayed fallback later no-ops.
    expect(await deliver(env, fallback!.body)).toBe("ack");
    expect(digestCount()).toBe(1);
  });

  it("counts a browser-quota skip as settled", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("Rate limit exceeded");
    });
    const { env, sent } = makeEnv(db);
    await worker.scheduled({} as ScheduledEvent, env, {} as ExecutionContext);
    const companies = sent.filter((s) => s.body.type === "company");
    sent.length = 0;
    for (const c of companies) expect(await deliver(env, c.body)).toBe("ack");
    expect(sent.map((s) => s.body.type)).toEqual(["digest"]);
  });

  it("fallback builds the digest when a company never settles, and the late completion no-ops", async () => {
    const { env, sent } = makeEnv(db);
    await worker.scheduled({} as ScheduledEvent, env, {} as ExecutionContext);
    const fallback = sent.find((s) => s.body.type === "digest")!;
    const companies = sent.filter((s) => s.body.type === "company");
    sent.length = 0;
    await deliver(env, companies[0].body);
    await deliver(env, companies[1].body);
    // Company 3's consumer crashed (no catch ran); fallback fires.
    expect(await deliver(env, fallback.body)).toBe("ack");
    expect(digestCount()).toBe(1);
    const md = (db.sqlite.prepare("SELECT markdown FROM digests").get() as { markdown: string }).markdown;
    expect(md).toContain("1 of 3 companies had not finished");
    // Its retry later succeeds; the round is already built, so no second digest is enqueued.
    vi.stubGlobal("fetch", async () => Response.json({ note: "ok" }));
    await deliver(env, companies[2].body, 2);
    expect(sent).toHaveLength(0);
    expect(digestCount()).toBe(1);
  });

  it("does not report a job twice across consecutive digests", async () => {
    const { env, sent } = makeEnv(db);
    const now = Math.floor(Date.now() / 1000);
    db.sqlite.prepare(
      `INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url, tier, level, title)
       VALUES ('none:a', '1', ?, ?, 'h1', 'https://x/1', 'A', 'junior', 'Engineer')`
    ).run(now - 10, now - 10);
    await deliver(env, { type: "digest" });
    await deliver(env, { type: "digest" });
    const rows = db.sqlite.prepare("SELECT markdown FROM digests ORDER BY id").all() as { markdown: string }[];
    expect(rows).toHaveLength(2);
    expect(rows[0].markdown).toContain("Engineer");
    expect(rows[1].markdown).not.toContain("Engineer");
    expect(sent).toHaveLength(0);
  });
});

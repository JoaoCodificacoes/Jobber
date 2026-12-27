import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleMcp, type McpDeps } from "../src/mcp.js";
import type { Env } from "../src/types.js";
import { FakeD1 } from "./fake-d1.js";

const MCP_TOKEN = "test-mcp-token";
const NOW = Math.floor(Date.now() / 1000);

function makeEnv(db: FakeD1): Env {
  return {
    DB: db.asD1(),
    MCP_TOKEN,
    DIGEST_TOKEN: "test-digest-token",
  } as unknown as Env;
}

function makeDeps(overrides: Partial<McpDeps> = {}): McpDeps {
  return {
    recordRun: vi.fn(async () => {}),
    rateLimit: vi.fn(async () => null),
    detectCompany: vi.fn(async () => ({
      boardType: "greenhouse",
      slug: "acme",
      config: {},
      name: "Acme",
      supported: true,
      via: "direct" as const,
    })),
    addCompany: vi.fn(async () => ({ companyId: 99, existed: false, note: "scraped" })),
    createDraft: vi.fn(async () => ({ uid: "greenhouse:acme|1", provider: "test" })),
    ...overrides,
  };
}

function rpc(body: unknown, token: string | null = MCP_TOKEN): Request {
  return new Request("https://jobber.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const call = (name: string, args: Record<string, unknown> = {}, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

async function json(res: Response): Promise<any> {
  return res.json();
}

function seed(db: FakeD1) {
  const s = db.sqlite;
  s.exec(`
    INSERT INTO companies (id, name, board_type, slug, config_json, active)
      VALUES (1, 'Acme', 'greenhouse', 'acme', '{}', 1);
    INSERT INTO jobs (board, job_id, first_seen, last_seen, repost_hash, url, country, city, tier, level, categories, title)
      VALUES ('greenhouse:acme', '1', ${NOW}, ${NOW}, 'hash1', 'https://example.com/jobs/1', 'PT', 'Lisbon', 'A', 'junior', '["Engineering"]', 'Software Engineer');
    INSERT INTO scores (job_hash, profile_id, fit, quality, extracted_json, model, scored_at)
      VALUES ('hash1', 1, 88, 90, '{}', 'test', ${NOW});
    INSERT INTO digests (profile_id, created_at, since, markdown)
      VALUES (1, ${NOW}, ${NOW - 86400}, '# Digest\\nAcme Software Engineer');
  `);
}

describe("MCP endpoint", () => {
  let db: FakeD1;
  let env: Env;
  let deps: McpDeps;

  beforeEach(() => {
    db = FakeD1.withSchema();
    seed(db);
    env = makeEnv(db);
    deps = makeDeps();
  });

  it("rejects unauthenticated, wrong-token and DIGEST_TOKEN requests with 404", async () => {
    for (const token of [null, "wrong", "test-digest-token"]) {
      const res = await handleMcp(rpc(call("search_jobs"), token), env, deps);
      expect(res.status).toBe(404);
    }
  });

  it("does not accept MCP_TOKEN when the secret is unset", async () => {
    const noSecret = { DB: db.asD1() } as unknown as Env;
    const res = await handleMcp(rpc(call("search_jobs")), noSecret, deps);
    expect(res.status).toBe(404);
  });

  it("initialize negotiates the protocol version and tools/list exposes all tools", async () => {
    const init = await json(
      await handleMcp(
        rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
        env,
        deps
      )
    );
    expect(init.result.protocolVersion).toBe("2024-11-05");
    expect(init.result.serverInfo.name).toBe("jobber");
    expect(init.result.capabilities.tools).toBeDefined();

    const unknown = await json(
      await handleMcp(rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } }), env, deps)
    );
    expect(unknown.result.protocolVersion).toBe("2025-03-26");

    const list = await json(await handleMcp(rpc({ jsonrpc: "2.0", id: 3, method: "tools/list" }), env, deps));
    const names = list.result.tools.map((t: any) => t.name);
    expect(names).toEqual([
      "search_jobs",
      "get_digest",
      "list_applications",
      "list_drafts",
      "get_profile",
      "track_application",
      "update_application_status",
      "add_company",
      "create_draft",
    ]);
    const write = list.result.tools.find((t: any) => t.name === "track_application");
    expect(write.inputSchema.properties.confirm.type).toBe("boolean");
    expect(write.annotations.readOnlyHint).toBe(false);
  });

  it("notifications get 202 and GET gets 405", async () => {
    const notif = await handleMcp(rpc({ jsonrpc: "2.0", method: "notifications/initialized" }), env, deps);
    expect(notif.status).toBe(202);
    const get = await handleMcp(
      new Request("https://jobber.example/mcp", { headers: { authorization: `Bearer ${MCP_TOKEN}` } }),
      env,
      deps
    );
    expect(get.status).toBe(405);
  });

  it("search_jobs returns scored jobs with job_uid; get_digest and get_profile read scoped data", async () => {
    const search = await json(await handleMcp(rpc(call("search_jobs", { q: "acme", min_fit: 80 })), env, deps));
    expect(search.result.isError).toBe(false);
    expect(search.result.structuredContent.count).toBe(1);
    expect(search.result.structuredContent.jobs[0].job_uid).toBe("greenhouse:acme|1");
    expect(search.result.structuredContent.jobs[0].fit).toBe(88);

    const filtered = await json(await handleMcp(rpc(call("search_jobs", { min_fit: 95 })), env, deps));
    expect(filtered.result.structuredContent.count).toBe(0);

    const digest = await json(await handleMcp(rpc(call("get_digest")), env, deps));
    expect(digest.result.structuredContent.markdown).toContain("Acme Software Engineer");

    const profile = await json(await handleMcp(rpc(call("get_profile")), env, deps));
    expect(profile.result.structuredContent.profile_id).toBe(1);
    expect(profile.result.structuredContent.config).toBeDefined();
    expect(JSON.stringify(profile.result.structuredContent)).not.toContain("facts");
  });

  it("write without confirm previews and writes nothing; with confirm it writes + events", async () => {
    const preview = await json(
      await handleMcp(rpc(call("track_application", { job_uid: "greenhouse:acme|1", status: "applied" })), env, deps)
    );
    expect(preview.result.structuredContent.requires_confirmation).toBe(true);
    expect(preview.result.structuredContent.preview.job.company).toBe("Acme");
    expect(preview.result.structuredContent.preview.current_status).toBeNull();
    expect(preview.result.structuredContent.preview.new_status).toBe("applied");
    const count = db.sqlite.prepare("SELECT COUNT(*) AS n FROM applications").get() as { n: number };
    expect(count.n).toBe(0);
    expect(deps.recordRun).not.toHaveBeenCalled();

    const done = await json(
      await handleMcp(
        rpc(call("track_application", { job_uid: "greenhouse:acme|1", status: "applied", confirm: true })),
        env,
        deps
      )
    );
    expect(done.result.structuredContent.ok).toBe(true);
    const app = db.sqlite.prepare("SELECT status, applied_at FROM applications WHERE profile_id = 1").get() as any;
    expect(app.status).toBe("applied");
    expect(app.applied_at).not.toBeNull();
    const events = db.sqlite.prepare("SELECT status FROM application_events").all() as any[];
    expect(events.map((e) => e.status)).toEqual(["applied"]);
    expect(deps.recordRun).toHaveBeenCalled();

    // update_application_status follows the same two-step dance.
    const appId = done.result.structuredContent.application_id;
    const updPreview = await json(
      await handleMcp(rpc(call("update_application_status", { application_id: appId, status: "interviewing" })), env, deps)
    );
    expect(updPreview.result.structuredContent.preview.current_status).toBe("applied");
    expect((db.sqlite.prepare("SELECT status FROM applications WHERE id = ?").get(appId) as any).status).toBe("applied");

    const upd = await json(
      await handleMcp(
        rpc(call("update_application_status", { application_id: appId, status: "interviewing", confirm: true })),
        env,
        deps
      )
    );
    expect(upd.result.structuredContent.ok).toBe(true);
    expect((db.sqlite.prepare("SELECT status FROM applications WHERE id = ?").get(appId) as any).status).toBe("interviewing");
  });

  it("invalid status and unknown job/tool are tool errors, not writes", async () => {
    const bad = await json(
      await handleMcp(rpc(call("track_application", { job_uid: "greenhouse:acme|1", status: "hired", confirm: true })), env, deps)
    );
    expect(bad.result.isError).toBe(true);
    expect(bad.result.structuredContent.error).toContain("invalid status");

    const missing = await json(
      await handleMcp(rpc(call("track_application", { job_uid: "nope|1", confirm: true })), env, deps)
    );
    expect(missing.result.isError).toBe(true);

    const unknownTool = await json(await handleMcp(rpc(call("delete_everything")), env, deps));
    expect(unknownTool.error.code).toBe(-32602);

    const count = db.sqlite.prepare("SELECT COUNT(*) AS n FROM applications").get() as { n: number };
    expect(count.n).toBe(0);
  });

  it("add_company and create_draft only invoke their deps after confirm", async () => {
    const preview = await json(
      await handleMcp(rpc(call("add_company", { url: "https://boards.greenhouse.io/acme" })), env, deps)
    );
    expect(preview.result.structuredContent.requires_confirmation).toBe(true);
    expect(preview.result.structuredContent.preview.already_tracked).toBe(true);
    expect(deps.addCompany).not.toHaveBeenCalled();

    const done = await json(
      await handleMcp(rpc(call("add_company", { url: "https://boards.greenhouse.io/acme", confirm: true })), env, deps)
    );
    expect(done.result.structuredContent.ok).toBe(true);
    expect(deps.addCompany).toHaveBeenCalledOnce();

    const draftPreview = await json(
      await handleMcp(rpc(call("create_draft", { job_uid: "greenhouse:acme|1" })), env, deps)
    );
    expect(draftPreview.result.structuredContent.requires_confirmation).toBe(true);
    expect(deps.createDraft).not.toHaveBeenCalled();

    const draft = await json(
      await handleMcp(rpc(call("create_draft", { job_uid: "greenhouse:acme|1", confirm: true })), env, deps)
    );
    expect(draft.result.structuredContent.ok).toBe(true);
    expect(deps.createDraft).toHaveBeenCalledOnce();
  });

  it("write tool calls use the strict rate limit, reads the read limit", async () => {
    await handleMcp(rpc(call("search_jobs")), env, deps);
    await handleMcp(rpc(call("track_application", { job_uid: "greenhouse:acme|1" })), env, deps);
    const kinds = (deps.rateLimit as any).mock.calls.map((c: any[]) => c[0]);
    expect(kinds).toEqual(["read", "write"]);
  });
});

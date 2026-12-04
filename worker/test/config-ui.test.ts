import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";

const pk = "pk_test_c2V0dGxlZC1jcmFuZS02NjY4LmNsZXJrLmFjY291bnRzLmRldiQ";

describe("/config.js", () => {
  it("serves env config", async () => {
    const r = await worker.fetch(new Request("https://x/config.js"), { CLERK_PUBLISHABLE_KEY: pk, CLERK_FAPI_HOST: "a.b" } as any);
    const t = await r.text();
    expect(t).toContain('"clerkFapiHost":"a.b"');
    expect(t).toContain(pk);
  });
  it("derives host from key", async () => {
    const r = await worker.fetch(new Request("https://x/config.js"), { CLERK_PUBLISHABLE_KEY: pk } as any);
    expect(await r.text()).toContain('"clerkFapiHost":"settled-crane-6668.clerk.accounts.dev"');
  });
});

describe("index.html", () => {
  it("has no hardcoded clerk config", () => {
    const h = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    expect(h).not.toMatch(/pk_test_|clerk\.accounts\.dev|\?r=/);
  });
});

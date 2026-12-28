# jobber worker

Daily cron (04:00 UTC) enqueues one message per active company in D1 `companies`;
the queue consumer fetches each board, normalizes, hashes, upserts into `jobs`,
and a trailing sentinel message builds the tiered digest into `digests`.

## Deploy

Automatic on push to `main` (paths: `worker/**`) via `.github/workflows/deploy.yml`,
using the `CLOUDFLARE_API_TOKEN` repo secret. Manual: `npm run deploy` (needs a token).

## Secrets

- `DIGEST_TOKEN` — set with `npx wrangler secret put DIGEST_TOKEN`; the
  `GET /digest?token=...` route 404s until it exists.
- `MCP_TOKEN` — set with `npx wrangler secret put MCP_TOKEN` (use a long
  random value, e.g. `openssl rand -hex 32`). Dedicated bearer secret for
  `POST /mcp` only; see below.

## MCP endpoint (`POST /mcp`)

Model Context Protocol over Streamable HTTP (hand-rolled JSON-RPC 2.0 in
`src/mcp.ts`, protocol versions `2025-03-26` / `2024-11-05`, stateless —
no SSE stream, `GET` returns 405). Point any MCP client at
`https://<worker-origin>/mcp` with header `Authorization: Bearer <MCP_TOKEN>`.

Auth is deliberately narrow: `MCP_TOKEN` authenticates as the owner profile
(profile 1), is **not** admin, and is not accepted on any other route. The
legacy `DIGEST_TOKEN` is **not** accepted on `/mcp` (it is broader). A Clerk
JWT also works and resolves to that user's own profile. Unauthenticated
requests get 404, like every other route. Read tool calls count against
`RL_READ` (120/min); write tool calls against `RL_STRICT` (10/min).

Tools:

- Read: `search_jobs` (q / tier / level / min_fit / limit, best fit first),
  `get_digest`, `list_applications` (optional status filter), `list_drafts`
  (metadata only), `get_profile` (search config only — never CV facts).
- Write, **confirm-before-act enforced server-side**: `track_application`,
  `update_application_status`, `add_company`, `create_draft`. Each takes
  `confirm: boolean`; without `confirm: true` the tool writes nothing and
  returns `{ requires_confirmation: true, preview: {...} }` with the resolved
  job/company names, so the calling agent must show the user what would
  change and re-call with `confirm: true`. As everywhere in Jobber, nothing
  ever submits an application — the user presses Submit.

## Local

- `npm run dev` — wrangler dev with `--test-scheduled`
- `npm run typecheck`
- `npx wrangler d1 execute jobber --remote --file ../schema/schema.sql` — schema apply

## UI (public/index.html)

Chat-first briefing. The cover screen signs you in with Clerk
and animates into the app. Default view is the chat: `POST /chat` parses each
message into a structured intent (rules first, small model fallback) and answers
with data — digest, job matches, pipeline, draft candidates. Track/draft turns
are only ever proposed; the UI records the action after you confirm. Other views:
Jobs (scored cards), Applications (status board), Drafts (generated CVs via
`GET /drafts`), Settings (BYOK keys, sign out).

## Clerk instance (dev -> production)

The UI gets its Clerk config from the worker at `GET /config.js`, built from the
`[vars]` in `wrangler.toml`; nothing is hardcoded in `public/index.html`.
Clerk-js/@clerk/ui major versions are pinned at the top of the loader script in
`index.html`.

To move off the development instance:
1. In the Clerk dashboard create a Production instance and add your custom
   domain (Clerk shows the DNS records, incl. the `clerk.<domain>` CNAME, to add).
2. Copy the production publishable key (`pk_live_...`). Set
   `CLERK_PUBLISHABLE_KEY` in `wrangler.toml` to it, and `CLERK_FAPI_HOST` to
   `clerk.<your-domain>` (if omitted, it is derived from the key).
3. `wrangler secret put CLERK_SECRET_KEY` with the production `sk_live_...` key.
4. In Clerk (Domains / Paths) add this worker's origin as an allowed origin, then deploy.

## Boards

Step 2 fetchers: ashby, greenhouse, lever, smartrecruiters. Coming: workable,
workday, atlassian, json-api. needs-browser boards require Browser Rendering (Step 2.5).

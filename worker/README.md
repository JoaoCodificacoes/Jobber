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
- `MCP_TOKEN` — optional fallback only (see below); set with
  `npx wrangler secret put MCP_TOKEN` (use a long random value, e.g.
  `openssl rand -hex 32`). Not needed for the normal OAuth connection.

## MCP endpoint (`POST /mcp`)

Model Context Protocol over Streamable HTTP (hand-rolled JSON-RPC 2.0 in
`src/mcp.ts`, protocol versions `2025-03-26` / `2024-11-05`, stateless —
no SSE stream, authenticated `GET` returns 405).

### Connecting (OAuth, the normal way — no pasted token)

Point any MCP client at `https://<worker-origin>/mcp` and let it run the
OAuth flow: unauthenticated requests get `401` with a `WWW-Authenticate`
challenge pointing at `/.well-known/oauth-protected-resource/mcp` (RFC 9728),
which names Clerk as the authorization server. The user signs in with Clerk,
approves consent, and the client sends the resulting access token. The
worker accepts it only if its `aud` is exactly the `/mcp` URL and its scope
includes `profile` (advertised scopes: `profile`, `email`, `offline_access`);
it then resolves to that user's own profile.

One-time Clerk Dashboard setup:

1. **Agents → MCP servers → Add MCP server**, MCP URL =
   `https://jobber-pipeline.joao-david-ferreira14.workers.dev/mcp`
   (the exact canonical URL — Clerk issues tokens with it as `aud`, and the
   worker checks it byte-for-byte; use the same URL in the MCP client).
   Adding the first MCP server turns on audience (`aud`) claims.
2. Select **Allow public clients to connect** (turns on Client ID Metadata
   Documents / CIMD), or under **OAuth applications → Settings → Client
   onboarding** enable CIMD and/or Dynamic Client Registration (DCR), so MCP
   clients can register themselves. Set default scopes to
   `profile email offline_access` if asked.
3. If the instance already had MCP servers, check **OAuth applications →
   Settings → Include Audience** is on.
4. Deploy, then optionally verify with `clerk agents mcp check <mcp-url>`
   (add `--instance prod` for a production instance).

Note: the Clerk instance is currently a development instance
(`*.clerk.accounts.dev`); the same steps apply when moving to production,
with the production instance's MCP server registration.

### Auth details / fallbacks

Auth is deliberately narrow, checked in this order: Clerk OAuth access token
(audience + scope checked, above) → Clerk session JWT (no `aud`/`scope`
claims; a JWT carrying either is treated as an OAuth token and must pass
that check) → `MCP_TOKEN` bearer fallback, which authenticates as the owner
profile (profile 1), is **not** admin, and is not accepted on any other
route. The legacy `DIGEST_TOKEN` is **not** accepted on `/mcp` (it is
broader). Unauthenticated/invalid requests get the 401 OAuth challenge
(unlike other routes, which 404). `/.well-known/oauth-authorization-server`
passes through Clerk's metadata for clients that look on this host. Read
tool calls count against `RL_READ` (120/min); write tool calls against
`RL_STRICT` (10/min).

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

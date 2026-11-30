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

## Local

- `npm run dev` — wrangler dev with `--test-scheduled`
- `npm run typecheck`
- `npx wrangler d1 execute jobber --remote --file ../schema/schema.sql` — schema apply

## Boards

Step 2 fetchers: ashby, greenhouse, lever, smartrecruiters. Coming: workable,
workday, atlassian, json-api. needs-browser boards require Browser Rendering (Step 2.5).

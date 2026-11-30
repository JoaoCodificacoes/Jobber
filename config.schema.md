# companies.json — the pipeline's core config

The company list is the primary input. Everything else (fetchers, tiers, hashing,
scoring) is generic machinery driven by this file. Adding a company = editing JSON,
never editing code.

## Shape

```jsonc
{
  "companies": [
    {
      "name": "Human-readable name (required, unique)",
      "board_type": "greenhouse | ashby | lever | smartrecruiters | workable |
                     workday | atlassian | json-api | browser | links-only",
      "slug": "board slug / key (required)",
      "active": true,           // inactive boards are skipped by cron
      "config": { },            // board-specific overrides (see below)
      "notes": "free text: gotchas, board quirks, history"
    }
  ]
}
```

## config overrides per board_type

| board_type | config keys | Purpose |
|---|---|---|
| greenhouse | `fetchOffices` | boards that hide the city in /offices (Cloudflare, Datadog) |
| greenhouse | `boardSlug` override | special boards like discordinternational |
| ashby | — | slug is the job-board name (e.g. `mistral.ai` with a dot) |
| json-api | `endpoint`, `params`, `multiLocationDetail` | custom endpoints (Amazon search.json + normalized_country_code[]; Workday JSON + per-location detail calls) |
| workday | `multiLocationDetail` | postings with many locations need a detail call per posting |
| browser | `playbook` | headless sites — v1 NOT supported in the Worker; scraper remains the source |
| links-only | — | unscrapeable boards (Tesla, SIG, Two Sigma, Klarna, ...): careers URL shown in the UI, never in digests as a match |
| any | `batchClass` | `light` (queue batch=5) or `heavy` (batch=1, one parse per invocation) |

## Rules

1. **Source of truth is git.** companies.json lives in the repo; D1's `companies` table
   is a projection, re-imported on deploy/import script run. Never hand-edit D1.
2. **Adding a company is a one-PR change** — JSON + a link check of the careers URL.
   CI validates the file (required fields, unique names, known board_type).
3. **Every gotcha from HANDOFF.md is expressed here, not in fetcher code** — the
   fetchers stay generic; quirks live as config values (fetchOffices, boardSlug,
   params, multiLocationDetail).
4. **`active: false` never deletes history.** Jobs rows are kept; the board is just
   skipped. Boards that parse 0 jobs twice consecutively auto-deactivate with a digest
   note, so the config self-heals (JetBrains-style frozen boards).
5. **links-only companies never reach scoring** — they can appear in a "known
   unscrapeable" list in the UI, but the pipeline never pretends to have their jobs.

## Import

`npm run import:companies` (added with PR #2) upserts the JSON into the D1
`companies` table (idempotent by board_type+slug), preserving job history.

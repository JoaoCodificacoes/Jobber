# Job Application Pipeline — Design v2 (worked)

Status: design phase. Every section below is worked to a concrete, buildable decision.
Build order at the end; each step ships as its own PR and needs user agreement before
implementation starts.

## 0. Locked decisions (agreed with user)

| Decision | Choice |
|---|---|
| Hosting | Cloudflare free plan: Workers, Queues, D1, R2, Vectorize, Durable Objects, Browser Rendering |
| AI | Workers AI only (no Claude, no AI Gateway, no paid models). Small model for bulk, strongest model for drafts. Pluggable interface. |
| CV | HTML template + cv-facts substitution → PDF via Browser Rendering, **regenerated on demand** (no R2; drafts store HTML in D1). LaTeX archived. |
| Coverage | Every European country, tiered digest; no role dropped for location |
| Rescoring | Content-hash skip |
| Auth | Clerk free tier; **internal user identity is `users.id`**, Clerk is only a provider mapping (`users.clerk_user_id`) — swappable without data migration. Public target-list page stays public and personal-fact-free. |
| Rate limiting | Workers RL binding per route class + DO per-profile daily AI budget |
| Existing code | worker/ prototype kept as reference; scraper stays discovery/reference |
| Applications | Draft/prefill only. User presses Submit. |

## 1. Flow and schedule

```
cron 04:00 UTC ─► enqueue 1 msg/company (≈250 msgs, ~750 queue ops)
queue consumer (batch=5) ─► per company: fetch light endpoint (or optional R2-range fallback for heavy boards)
  └► normalize → country/city/tier → content hash → D1 upsert
       ├─ hash seen  → UPDATE last_seen (+url if changed); done, no AI
       └─ hash new   → tier+level+dealbreaker pass?
            ├─ no  → store, done (no Neurons spent on rejects)
            └─ yes → fetch description (desc endpoint or R2-range) → re-hash
                 → Workers AI score+extract → scores row → Vectorize upsert
                 → digest batch
digest 1 msg at end of queue drain (consumer sees empty batch → sentinel)
```

**Why batch=5:** 50 subrequests/invocation free cap; each company is 1–3 fetches, so 5
companies ≈ ≤15 fetches leaves headroom for R2/D1 calls (which also count as subrequests).
Max batch timeout 30 s keeps us inside wall-clock comfort; CPU per company is 0.5–3 ms
measured, ~15 ms/batch worst case is over the 10 ms free CPU cap — mitigation: the heavy
part (R2 ranges, JSON.parse of big feeds) is IO, and JSON.parse cost is the real CPU
driver, so consumer parses at most ONE feed per invocation (batch=1 for heavyweight
boards, batch=5 only for tiny ones). Board type carries a `batch_class` in
`companies.config_json`.

**Cron triggers used:** 1 of 5 (`04:00`). Reserved: one manual-trigger slot for
`--new`-style on-demand runs (auth-gated route), leaving 3 spare.

**Sentinel/digest:** last consumer message is a sentinel `{"type":"digest"}` produced by
the cron scheduled handler AFTER all company messages; queue is FIFO per partition on
free, which is good enough — digest renders "new since last digest" from D1 by
`last_seen > last_digest_at` in `runs`, so FIFO violation is harmless.

## 2. Fetch layer

**The company list (companies.json) is the core config** — see `config.schema.md`.
Adding a company is a JSON edit + PR, never a code change; all board quirks
(fetchOffices, special slugs, endpoint params, multi-location detail calls) are
config values, not fetcher branches. D1's `companies` table is a git-projection,
re-imported on change, never hand-edited.

Per board type, the exact light endpoint (all measured, in HANDOFF.md):

| Board | Endpoint | Payload | CPU |
|---|---|---|---|
| Greenhouse | board-api?content=false (+ `/offices` only for office-hiding boards: cloudflare, datadog) | 0.5 MB | 1.4 ms (3.9 w/ offices) |
| Ashby | non-user-graphql `ApiJobBoardWithTeams` | 0.14 MB | 0.5 ms |
| Lever | paged 50/page | ~2 ms/page | |
| SmartRecruiters | 100/page | 0.7 MB | |
| Workable / Workday / Atlassian / JSON-API | as in scraper | small | |
| browser-only sites | NOT in worker v1; scraper stays source, links-only in D1 | — | |
| heavy feeds (any board we add that's >1 MB) | **optional, deferred**: R2 archive path if ever needed; v1 onboards no heavy boards | ~3 ms/range |

**R2 archive path (user's tested idea, formalized):**
1. `fetch()` with streaming body → pipe to `PUT /raw/{board}/{yyyy-mm-dd}.json` in R2
   (no parse; zero JSON.parse CPU).
2. Metadata from step 1: byte length. Consumer then reads ranges of 300 KB with overlap
   of ~2 KB, finds `},{` boundaries with `indexOf`, JSON.parse only the complete job
   objects in range. Each range ≈ 3 ms CPU.
3. Keeps daily snapshot for free (repost detection + diff by hash set) and a 90-day
   lifecycle rule to bound storage (~9.5 MB/day worst case ≈ 0.9 GB/90d, free R2 10 GB).

**Gotcha table from HANDOFF is encoded as `config_json` overrides** (e.g. Cloudflare
needs offices, Discord → discordinternational board slug, Amazon needs
`normalized_country_code[]` params, Workday multi-location → detail call per posting).
Scraper's companies.json is the source of truth, imported verbatim into `companies`.

## 3. Normalization and country/tier mapping

Single `normalizeJob(board, raw)` → `Job` object. Rules:

- **Country:** every board's location field is mapped to ISO-3166-1 alpha-2. Fixed
  in-repo `countries.json`: ISO list + "Europe?" boolean (including non-EU European:
  UK, CH, NO, IS, RS, UA...; excluding borderline: IL, TR, RU — decided: excluded; EMEA
  postings with no resolvable country → resolved per-location if possible, else dropped
  with `runs.notes` entry so we can see why).
- **"Remote" handling:** `country = 'remote-eu'` only when posting says remote and
  restricts to Europe (e.g. "Remote (Europe)"). "Remote (Germany)" → DE.
- **Multi-location postings** (Workday case): expand to one Job row per distinct
  (country, city); the row set shares `repost_hash`. A posting with a Lisbon option lands
  Tier A.
- **Tier assignment:** A = PT, remote-eu. B = IE, GB, NL. C = every other European
  country. Tier table lives in code, one place.
- **Level:** regex + title-keyword classifier (junior, graduate, new grad, entry,
  associate, mid, II; excluded: senior, staff, principal, lead, manager, director,
  architect). `exclude_levels` per profile filters before any AI spend; ambiguous titles
  go to AI scoring with `level: null` and the score prompt is told to flag mismatch.

## 4. Content hash (rescoring skip)

```
normalized_description = strip_boilerplate(raw_desc)   // EO/AA blocks, ATS chrome, nav
                         .toLowerCase().normalize("NFKC")
                         .replace(/\s+/g, " ").trim()
repost_hash = sha256(title ‖ country ‖ city ‖ level ‖ normalized_description)
```

- Location IS part of the hash → a repost in a new city rescoring is intentional.
- Boilerplate strip uses a small fixed pattern list; strip list lives in repo, versioned.
  Changing strip list bumps `strip_version` which salts the hash → one full rescore,
  visible and deliberate.
- Hash skip point: after list-fetch we hash title+location+level only (`list_hash`);
  if unseen → fetch description → full `repost_hash`. If full hash seen but list hash
  differs → only `last_seen` bump + url update. Two-key scheme avoids fetching
  descriptions for known jobs entirely.
- Repost detection: same `repost_hash`, new URL → flag in digest as "repost", no rescore.

## 5. AI layer (Workers AI only)

**Scoring is two-dimensional — fit AND opportunity quality.** The Graphcore case
from the target list is the test: fit-perfect junior role (AI chips, Europe, graduate
intake) that is still a weak opportunity (bottom-of-market pay, acquired, drifting).
Fit alone would rank it next to Stripe Dublin; the quality dimension demotes it.

The AI call produces **one combined record** (single call, halves cost):

```jsonc
{
  "fit": 0-100,              // role matches profile query + level?
  "quality": 0-100,          // role worth applying to at all?
  "pay_hint": { "currency": "GBP", "range": [45000, 55000],
                "basis": "est | posted | unknown" },
  "quality_flags": ["pay-below-floor", "recent-layoffs", "acquired"],
  "company_notes": "strengths / risks",
  "hard_requirements": [], "soft_requirements": [], "red_flags": []
}
```

**Quality thresholds are profile config, currency-aware, never hardcoded:**

```jsonc
"quality": {
  "pay_floor": { "A": 55000, "B": 60000, "C": 50000 },  // EUR-equivalent per tier
  "penalize": ["below-market-pay", "recent-layoffs", "acquired-and-drifting"],
  "hard_drop": []                                          // dealbreakers live separately
}
```

**Below-floor roles are demoted, not dropped**: the digest has a collapsed
"Low-pay / weak-signal" section at the bottom with quality_flags visible — the
target list keeps a labeled Graphcore entry for the same reason: an unusually
interesting problem at poor pay stays findable without polluting the main list.
Only explicit profile dealbreakers hard-drop.

Pay honesty: `pay_hint.basis` is always est/posted/unknown; the digest shows the
basis and never presents an estimate as a published figure.

| Step | Model class | Volume/day | Neuron budget |
|---|---|---|---|
| score+extract | small instruct (e.g. llama-3.1-8b-instruct class) | ≈5–20 new passers | ~10–40 |
| NL query parse | same small model | ad-hoc, user-triggered | ~1–2/query |
| draft (CV wording, answers) | strongest available (e.g. llama-3.3-70b class) | ≈3–5 | bulk of budget |
| embeddings (Vectorize) | embedding model of matching dims | per new job | ~small |

Total realistic: well under 10k Neurons/day. DO budget guard hard-stops draft generation
at a configurable daily cap regardless of rate-limit state.

**Prompts (v1 spec, to be tuned in Step 3):**
- `score`: system = "You score job fit AND opportunity quality. Return strict JSON:
  {fit 0-100, quality 0-100, pay_hint, quality_flags[], hard_requirements[],
  soft_requirements[], red_flags[], company_notes}". User = profile query +
  quality config + job description. Temperature 0. Output must parse as JSON or
  the run logs it, retries once, then marks job `score_error` — never silently dropped.
- `extract`: same call, merged output (one AI call does score+extract — halves cost).
- `draft`: system = "Rewrite CV facts into a job-targeted draft. Use ONLY facts present
  in cv-facts.json. Never invent metrics, employers, dates, or titles. Mark any claim
  you cannot source with [UNSUPPORTED] so the user sees it." — this is the
  verify-everything rule enforced at the prompt level, plus a post-check that no
  `[UNSUPPORTED]` markers and no out-of-facts numbers survive into the draft.

## 6. Draft + CV (HTML → PDF)

- `cv/template.html` + `cv/styles.css`: print CSS (`@page`, `page-break-*`), populated
  from `cv-facts.json` per job. Template ported from user's LaTeX CV (from their `cv`
  repo, with permission) in Step 4.
- Facts gating: single module `facts.ts` is the ONLY reader of `cv-facts.json`; drafts,
  answers, and PDFs get facts exclusively through it. Public routes cannot reach it.
- PDF: Browser Rendering `page.setContent(html)` → `page.pdf({format:'A4',
  printBackground:true, preferCSSPageSize:true})` **regenerated on demand when the
  user requests it** — drafts store only HTML in D1; no object storage. 2–5 s per
  render; free 10 min/day ⇒ ~120+ renders/day ceiling; DO budget cap set far below.
- ATS-safety: Chromium `page.pdf()` emits selectable text; fonts limited to a small
  embedded set; no multi-column layouts in template (single-column for ATS parse).

## 7. Auth, routes, rate limits

Routes (all under one Worker; target-list page is a static asset or Workers Route to
existing published page — decision: keep current published page as-is, Worker doesn't
serve it; nothing public changes):

| Route | Auth | RL class |
|---|---|---|
| `GET /digest` | Clerk JWT | READ |
| `GET /digest/:date` | Clerk JWT | READ |
| `POST /search` (NL) | Clerk JWT | STRICT (10/min) + DO budget |
| `POST /draft/:job_hash` | Clerk JWT + profile ownership | STRICT + DO budget |
| `GET /drafts/:id.pdf` | Clerk JWT + ownership | READ |
| `POST /run/trigger` (manual scrape) | Clerk JWT + admin flag | STRICT |
| scrape/cron/queue | no HTTP surface | — |

Middleware: verify Clerk JWT via cached JWKS (Cache API), `clerk_user_id → users.id →
profiles.id`; every query scoped `profile_id = :current`. User identity is `users.id`
(internal); Clerk is replaceable without touching scores/drafts/profiles data. Rate-limit bindings `RL_READ` (120/min),
`RL_STRICT` (10/min) applied in middleware by route class; DO `BudgetGuard` per profile
tracks daily AI spend (Neurons estimated per call) and returns 429 with reset time.

Secrets: `CLOUDFLARE_API_TOKEN` (GitHub repo secret, for Actions deploy), Clerk keys via
`wrangler secret put`. Never in code, chat, or PRs.

## 8. Verification & failure handling

- **Link checks:** every job that enters the digest gets a HEAD/GET check at digest
  time; result row in `link_checks`. Known false-negative hosts (Booking, HRT, Revolut,
  Epic) get headless re-check via Browser Rendering instead of plain HTTP.
- **Audit:** `runs` row per cron/queue-batch: companies, messages, bytes, error counts,
  CPU notes. Post-deploy: compare real CPU (dashboard) vs estimates before Step 3.
- **Queue failures:** max_retries=2 then dead-letter queue (free) `job-scrape-dlq`; DLQ
  depth surfaces in digest header so silent scrape failures are visible.
- **AI failures:** retry once, then `score_error` state, digest shows it; never drop.
- **Parse failures:** board schema changes break normalizers; each normalizer logs
  `parse_error` count to `runs` — a board that returns 0 jobs twice in a row is flagged
  `companies.active=0` with a digest note (the JetBrains-frozen-board case).

## 9. Lifecycle / growth

- **R2: not used in v1.** Raw-archive fallback (300 KB ranges, ~3 ms) is documented but
  only added if a heavy board is onboarded. PDFs are regenerated on demand. Free
  footprint in v1: D1 + Vectorize + Queues + Browser Rendering + Workers AI.
- D1: ~200 new jobs/day → 70k rows/year; fine. Scores only for passers.
- Vectorize: index per new passer; delete when job URL dies (link check detects) —
  Vectorize free tier 100k vectors, ample.

## 10. Build order (each gated on user agreement)

1. **PR #1** — this design + schema + skeleton (cron, queue, D1, runs audit, no AI).
   Acceptance: deploy runs, `runs` rows appear, real CPU visible in dashboard.
2. **Digest** — fetch/normalize/hash for Greenhouse+Ashby+Lever+SmartRecruiters first
   (the four measured boards), tiered digest, link checks. No auth yet (token-gated
   interim). Acceptance: digest matches scraper's `--new` output on same date.
3. **AI** — score+extract, NL search, Vectorize. Acceptance: 20-job benchmark of
   model choice, scores sanity-checked by user.
4. **CV** — LaTeX→HTML port, cv-facts, drafts, PDF. Needs user's personal inputs.
5. **Auth+RL** — Clerk, budgets, ownership. (Could merge earlier if digest goes UI.)
6. **ATS prefill** — career-ops-inspired, own code; draft/prefill only.

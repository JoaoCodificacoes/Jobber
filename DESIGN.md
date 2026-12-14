# Job Application Pipeline — Design v2 (worked)

Status: design phase. Every section below is worked to a concrete, buildable decision.
Build order at the end; each step ships as its own PR and needs user agreement before
implementation starts.

## 0. Locked decisions (agreed with user)

| Decision | Choice |
|---|---|
| Hosting | Cloudflare free plan: Workers, Queues, D1, R2, Vectorize, Durable Objects, Browser Rendering |
| AI | Workers AI as free default + BYOK adapters (user's own OpenAI/Anthropic/Gemini/Grok/Mistral API keys, encrypted per-user). **Cost principle: €0 by default.** BYOK is opt-in twice (key configured AND explicitly chosen per use); without a key the whole pipeline — including drafts — runs on free-tier Neurons with graceful degradation, no credit card, no overage billing. Consumer-subscription OAuth is client-locked and ToS-prohibited: documented as a non-starter. | |
| CV | Parsed once into a structured CV document (D1) → edited in-app → Jake's-Resume HTML/CSS → PDF via Browser Rendering, **regenerated on demand** (no R2). |
| Coverage | Every European country, tiered digest; no role dropped for location |
| Rescoring | Content-hash skip |
| Auth | Clerk free tier; **internal user identity is `users.id`**, Clerk is only a provider mapping (`users.clerk_user_id`) — swappable without data migration. Public target-list page stays public and personal-fact-free. |
| UI | Chat-first: the digest, NL search, and drafting are a conversation; each turn shows the parsed structured intent for confirmation before acting |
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

## 5. AI layer (providers: Workers AI default, BYOK optional)

**No consumer-subscription OAuth.** Claude.ai / ChatGPT / Codex-CLI device flows
authorize only their first-party client_ids; third-party apps cannot register, and
reusing CLI tokens violates provider ToS. The legitimate paid path is each user's own
API key (BYOK), used against the provider's official API.

**BYOK mechanics:** user pastes their own provider API key once (chat settings);
it is stored encrypted per-user (WebCrypto AES-GCM; master key is a Worker secret,
never in D1 plaintext), decrypted only in memory at call time, never logged or echoed.
Used exclusively for that user's drafts/answers; scoring always stays on the free
default so bulk never burns user money. If no key is configured or the call fails,
drafts fall back to the free model with a note in the reply stating which provider
produced it. Usage bills to the user's own provider account (a draft costs cents).

```
providers: workers-ai (free default, always available)
           byok:anthropic, byok:openai, byok:mistral (per-profile choice)
step→provider: fit+extract → free default (bulk, cheap)
               drafts/answers → strongest configured provider, fallback to default
```

**Fit is computed, never labeled.** The target list's "Strong fit" is human judgment
of a specific CV; the engine derives it per person:

- Profile gains a derived **experience model**: CV parsed once into structured
  capabilities (skills, domains, level signal, sourced metrics via the cv-facts gate).
- Job extraction produces the demand side (hard/soft requirements).
- `fit` = semantic + requirement match between the two (Vectorize embeddings +
  scoring model). "Supplier payouts on Stripe Connect" in one person's CV makes
  Stripe Money Movement a 90 for them and a 40 for a checkout-only engineer —
  same engine, different person, different ranking.
- **Every fit score is explainable**: the digest shows which CV facts matched which
  requirements. No black-box numbers.

**Two-dimensional scoring: fit AND opportunity quality.** The Graphcore case
from the target list is the test: fit-perfect junior role (AI chips, Europe, graduate
intake) that is still a weak opportunity (bottom-of-market pay, acquired, drifting).
Fit alone would rank it next to Stripe Dublin; the quality dimension demotes it.

**Chat-first UX.** The UI is a conversation, not pages:
- "what's new today" → digest; "junior payouts roles in Dublin" → structured filter,
  parsed and shown back ("parsed as: roles=[payouts], level=[junior], country=[IE]"),
  then applied on confirm — never applied silently.
- "draft an application for the Stripe one" → draft flow, preview in-chat, PDF on demand.
- Each turn is auditable: the parsed intent and action are stored with the message.
  Auth/rate limits from §7 apply to the chat endpoint exactly as before.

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

Total realistic: well under 10k Neurons/day. But the free quota is the budget — so it is
guarded explicitly, not assumed:

**Neuron frugality (design invariants):**
- Hash-skip: spend scales with *new roles*, not with the ~1,100-job daily scan.
- Filters before AI: tier/level/dealbreaker rejects cost zero Neurons.
- Small model for bulk (scoring/parsing/embeddings); strong model only on explicit drafts.
- Embeddings only for passers (Vectorize insert costs Neurons — the forgotten consumer).

**DO budget guard = a configured ceiling, default 2,000 Neurons/day (20% of quota),
with a degradation ladder — the cap never breaks the pipeline:**
1. warning note in digest at 80%
2. drafts stop first (most expensive, least time-critical; jobs stay in D1)
3. embeddings stop next (search degrades to keyword-only; scoring unaffected)
4. scoring stops last; new jobs queue as score_pending, scored at quota reset
5. digest and search never need AI — they always work

Every runs row records estimated Neurons spent, so the dashboard estimate can be
calibrated against real usage after the first weeks.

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

## 6. Draft + CV (one document → in-app editor → PDF)

- **Parse once, store the document.** An uploaded CV (PDF or text) is parsed a
  single time (`facts.ts` `parseCv`): layout-aware PDF text (`cv/pdftext.ts`:
  lines rebuilt from glyph positions, wrapped bullets re-joined, hidden link
  targets inlined, TeX accents/ligatures repaired) → one extraction call → a
  deterministic completeness check of every source line against the result
  (`cv/completeness.ts`). Missing lines are placed back **verbatim** by a small
  placement call (outline + missing lines only); anything still missing is
  listed for the user in the editor, never silently dropped. The result is
  stored as a structured CV document (`facts.doc_json`, shape in `cv/doc.ts`)
  plus the facts every other module reads, kept in step on each edit.
  Embeddings were considered and rejected for this: they help matching but
  cannot be turned back into CV text.
- **Drafts are documents too** (`drafts.doc_json`): base document + tailored
  summary + facts-constrained skill order + budgeted bullet selection. The
  tailoring call sees a compact brief (headline roles, the few JD-relevant
  bullets, skills, scored requirements) — never the whole CV — because the body
  is copied from the stored document, not regenerated.
- **Layout:** Jake's Resume, ported once to CSS (`cv/doc.ts` `CV_CSS`) with
  embedded CMU Serif (Computer Modern, OFL). The same markup + stylesheet render
  the in-app page and the PDF, so what you see is what prints. Small caps are
  real capitals at two sizes — never CSS `font-variant`, whose synthesized
  glyphs PDF text extraction reads as nothing.
- **In-app editor** (`ui/src/components/cv/`): view, edit in place (Enter adds a
  bullet, margin controls move/add/remove), undo/redo, autosave, page-count
  guide, and AI help per scope. AI edits come back as a reviewable diff and are
  validated in code: no number, tech term, name or skill that is not already in
  the user's CV (`cv/assist.ts`).
- PDF: Browser Rendering `page.setContent(html)` → wait for fonts →
  `page.pdf({preferCSSPageSize:true})`, regenerated on demand, no review notes or
  badges in the file. 2–5 s per render; free 10 min/day.
- ATS-safety: single column, selectable text, embedded fonts; exported PDFs are
  re-parsed in tests (`test/fixtures/jobber-export.pdf`) to prove no line is lost.

## 7. Auth, routes, rate limits

Routes (all under one Worker; target-list page is a static asset or Workers Route to
existing published page — decision: keep current published page as-is, Worker doesn't
serve it; nothing public changes):

| Route | Auth | RL class |
|---|---|---|
| `POST /chat` (all user turns; digest/search/draft are intents) | Clerk JWT | STRICT (10/min) + DO budget |
| `GET /drafts/:id.pdf` | Clerk JWT + ownership | READ |
| `POST /run/trigger` (manual scrape) | Clerk JWT + admin flag | STRICT |
| scrape/cron/queue | no HTTP surface | — |

Middleware: verify Clerk JWT via cached JWKS (Cache API), `clerk_user_id → users.id →
profiles.id`; every query scoped `profile_id = :current`. User identity is `users.id`
(internal); Clerk is replaceable without touching scores/drafts/profiles data. Rate-limit bindings `RL_READ` (120/min),
`RL_STRICT` (10/min) applied in middleware by route class; DO `BudgetGuard` per profile
tracks daily AI spend (Neurons estimated per call) and returns 429 with reset time.

Secrets: `CLOUDFLARE_API_TOKEN` (GitHub repo secret, for Actions deploy), Clerk keys via
`wrangler secret put`. `BYOK_MASTER_KEY` (worker secret, any random string) is the
AES-GCM master key for stored BYOK provider keys (§5) — run `wrangler secret put
BYOK_MASTER_KEY` and apply `schema.sql`'s `ai_providers` table before first use.
Never in code, chat, or PRs.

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

-- Job Application Pipeline — D1 schema v1 (PR #1)

CREATE TABLE IF NOT EXISTS companies (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  board_type  TEXT NOT NULL,            -- greenhouse | ashby | lever | smartrecruiters | workable | workday | atlassian | json-api | browser
  slug        TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  active      INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_slug ON companies(board_type, slug);
-- jobs.board = '<board_type>:<slug>'; every listing query joins on this expression
-- (JOIN_COMPANY in worker/src/sql.ts). The CAST gives it TEXT affinity so the
-- planner can use the index against j.board; keep the expression in sync.
CREATE INDEX IF NOT EXISTS idx_companies_board ON companies(CAST(board_type || ':' || slug AS TEXT));

CREATE TABLE IF NOT EXISTS jobs (
  board       TEXT NOT NULL,
  job_id      TEXT NOT NULL,
  first_seen  INTEGER NOT NULL,          -- epoch seconds
  last_seen   INTEGER NOT NULL,
  repost_hash TEXT NOT NULL,             -- sha256(title || location || normalized_description || level)
  url         TEXT NOT NULL,
  country     TEXT,                      -- ISO 3166-1 alpha-2 or 'remote-eu'
  city        TEXT,
  tier        TEXT NOT NULL,             -- A | B | C (all-European coverage; no role dropped)
  level       TEXT,                      -- junior | new-grad | mid | senior | ...
  categories   TEXT NOT NULL DEFAULT '[]', -- JSON array of labels: ["Engineering","AI","Big Tech",...] (existing D1: ALTER TABLE jobs ADD COLUMN categories TEXT NOT NULL DEFAULT '[]')
  categories_version INTEGER NOT NULL DEFAULT 0, -- CATEGORIES_VERSION (src/categories.ts) the row was last classified with; backfill re-scans rows below current. '[]' = classified, no match
  title       TEXT NOT NULL,
  published_at INTEGER,                     -- board-provided posting date (epoch sec); NULL when the board does not expose one
  raw_ref     TEXT,                      -- R2 key of archived raw payload
  -- Stable, unique job key. repost_hash is NOT stable (it changes when the
  -- title/location/level changes) and NOT unique (identical postings on one
  -- board share it), so applications/drafts reference uid instead.
  -- Existing D1: schema/migrations/2026120400_stable_job_key.sql
  uid         TEXT GENERATED ALWAYS AS (board || '|' || job_id) VIRTUAL,
  PRIMARY KEY (board, job_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_hash ON jobs(repost_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_uid ON jobs(uid);
CREATE INDEX IF NOT EXISTS idx_jobs_tier ON jobs(tier, last_seen);
CREATE INDEX IF NOT EXISTS idx_jobs_first_seen ON jobs(first_seen);
CREATE INDEX IF NOT EXISTS idx_jobs_tier_first_seen ON jobs(tier, first_seen);
CREATE INDEX IF NOT EXISTS idx_jobs_uncategorized ON jobs(board) WHERE categories = '[]';

-- Job descriptions (list-level or per-job fetch), keyed on the stable
-- (board, job_id). Feeds /draft CV tailoring and scoreCatchup.
-- Existing D1: schema/migrations/2026120400_job_descriptions.sql
CREATE TABLE IF NOT EXISTS job_descriptions (
  board       TEXT NOT NULL,             -- `${board_type}:${slug}`, same as jobs.board
  job_id      TEXT NOT NULL,
  text        TEXT NOT NULL,             -- plain text, capped at 8000 chars by the worker
  source      TEXT NOT NULL,             -- e.g. ashby:list | greenhouse:job-page
  fetched_at  INTEGER NOT NULL,          -- epoch seconds
  PRIMARY KEY (board, job_id)
);

-- Scores stay keyed by repost_hash on purpose: a repost (changed hash) is
-- rescored. Always join them through the job row (s.job_hash = j.repost_hash).
CREATE TABLE IF NOT EXISTS scores (
  job_hash       TEXT NOT NULL,
  profile_id     INTEGER NOT NULL,
  fit            INTEGER NOT NULL,     -- role matches profile query + level
  quality        INTEGER NOT NULL,     -- worth applying to at all (pay, company strength)
  quality_flags  TEXT NOT NULL DEFAULT '[]',  -- e.g. ["pay-below-floor","acquired"]
  extracted_json TEXT NOT NULL,         -- includes pay_hint{currency,range,basis}
  match_json     TEXT,                   -- requirements/evidence table (auditable; NULL = legacy)
  fit_breakdown  TEXT,                   -- human-readable covered/missing/weights summary
  model          TEXT NOT NULL,
  scored_at       INTEGER NOT NULL,
  PRIMARY KEY (job_hash, profile_id)
);

CREATE TABLE IF NOT EXISTS drafts (
  id            INTEGER PRIMARY KEY,
  profile_id    INTEGER NOT NULL,
  job_hash      TEXT NOT NULL,                    -- repost_hash at draft time (informational)
  status        TEXT NOT NULL DEFAULT 'drafted',  -- drafted only; submission is the user's action
  html          TEXT NOT NULL,
  pdf_r2_key    TEXT,
  answers_json  TEXT,
  created_at    INTEGER NOT NULL,
  job_uid       TEXT,                             -- jobs.uid (stable key)
  tailoring_json TEXT,                            -- {skills_order, skills_promotions, selected_bullets, coverage, summary}
  facts_root    TEXT,                            -- sha-256 of facts_json at draft time (audit anchor)
  edit_ops      TEXT,                            -- legacy: accepted op log (JSON)
  base_html     TEXT,                            -- legacy: pre-edit snapshot
  doc_json      TEXT                             -- the draft as a CV document (src/cv/doc.ts)
);
CREATE INDEX IF NOT EXISTS idx_drafts_job_uid ON drafts(profile_id, job_uid);
CREATE INDEX IF NOT EXISTS idx_drafts_profile_created ON drafts(profile_id, created_at);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  clerk_user_id TEXT NOT NULL UNIQUE,         -- auth provider mapping; internal identity is users.id
  display_name  TEXT,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  config_json   TEXT NOT NULL DEFAULT '{}'  -- query, roles, levels, exclude_levels, tiers, dealbreakers, cv_facts_ref, answers_ref
);
CREATE INDEX IF NOT EXISTS idx_profiles_user ON profiles(user_id);

-- Owner seed (migrations/2026120417_owner_user_profile.sql): every request is
-- scoped to the caller's profile; the owner is users.id 1 / profiles.id 1,
-- admin. Replace the placeholder with your Clerk user id ("user_...") after
-- applying: UPDATE users SET clerk_user_id = 'user_...' WHERE id = 1;
INSERT OR IGNORE INTO users (id, clerk_user_id, display_name, is_admin, created_at)
VALUES (1, 'owner-placeholder-set-me', 'owner', 1, CAST(strftime('%s', 'now') AS INTEGER));
INSERT OR IGNORE INTO profiles (id, user_id, config_json) VALUES (1, 1, '{}');

CREATE TABLE IF NOT EXISTS runs (
  id         INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  kind       TEXT NOT NULL,                -- cron | queue-batch | manual
  companies  INTEGER,
  messages   INTEGER,
  bytes      INTEGER,
  notes      TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_kind_started ON runs(kind, started_at);

CREATE TABLE IF NOT EXISTS link_checks (
  job_hash   TEXT NOT NULL,
  url        TEXT NOT NULL,
  status     INTEGER NOT NULL,             -- HTTP status or 0
  method     TEXT NOT NULL,                -- http | headless (Booking, HRT, Revolut, Epic re-check)
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (job_hash, url, checked_at)
);

-- Step 2: digest storage (added to production D1 via migration on deploy)
CREATE TABLE IF NOT EXISTS digests (
  id         INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL DEFAULT 1,   -- digests are per user
  created_at INTEGER NOT NULL,
  since      INTEGER NOT NULL,             -- window is (since, until_at] on jobs.first_seen
  markdown   TEXT NOT NULL,
  until_at   INTEGER,                      -- NULL on digests built before scrape rounds
  round_id   INTEGER                       -- scrape_rounds.id that produced it
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_digests_round ON digests(profile_id, round_id) WHERE round_id IS NOT NULL;

-- Scrape rounds (migration 2026120400): one row per cron run. The digest is
-- enqueued when done + failed reaches expected (or by a delayed fallback).
CREATE TABLE IF NOT EXISTS scrape_rounds (
  id                 INTEGER PRIMARY KEY,
  started_at         INTEGER NOT NULL,
  expected           INTEGER NOT NULL,     -- company messages enqueued
  done               INTEGER NOT NULL DEFAULT 0,
  failed             INTEGER NOT NULL DEFAULT 0, -- final failure after retries, or browser-quota skip
  digest_enqueued_at INTEGER,
  digest_built_at    INTEGER
);
CREATE TABLE IF NOT EXISTS scrape_round_items (
  round_id   INTEGER NOT NULL REFERENCES scrape_rounds(id),
  company_id INTEGER NOT NULL,
  outcome    TEXT NOT NULL,                -- done | failed
  at         INTEGER NOT NULL,
  PRIMARY KEY (round_id, company_id)
);
CREATE INDEX IF NOT EXISTS idx_digests_created ON digests(created_at);

-- Application tracker: the pipeline's ground truth (DESIGN.md step 6).
-- One row per (profile, job); the user always presses Submit.
CREATE TABLE IF NOT EXISTS applications (
  id          INTEGER PRIMARY KEY,
  profile_id  INTEGER NOT NULL,
  job_uid     TEXT,                                -- jobs.uid (stable key); NULL only for legacy rows whose job could not be resolved
  job_hash    TEXT,                                -- repost_hash at tracking time (informational)
  status      TEXT NOT NULL DEFAULT 'interested',  -- interested|drafted|applied|interviewing|offer|rejected|withdrawn
  notes       TEXT,
  applied_at  INTEGER,
  updated_at  INTEGER NOT NULL,
  UNIQUE (profile_id, job_uid)
);
CREATE INDEX IF NOT EXISTS idx_applications_profile_updated ON applications(profile_id, updated_at);
CREATE TABLE IF NOT EXISTS application_events (
  id          INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  status      TEXT NOT NULL,
  at          INTEGER NOT NULL
);

-- Personal CV facts (DESIGN.md §6): the ONLY personal data the worker keeps.
-- One row per profile; JSON matching CvFacts (src/facts.ts). Never in the repo.
CREATE TABLE IF NOT EXISTS facts (
  profile_id   INTEGER PRIMARY KEY,
  facts_json   TEXT NOT NULL,
  updated_at   INTEGER NOT NULL,
  doc_json     TEXT,                              -- the structured CV document (parsed once, then edited)
  source_text  TEXT,                              -- CV text as uploaded (honesty corpus for AI edits)
  parse_report TEXT                               -- completeness check of the parse (unplaced lines)
);

-- BYOK provider keys (DESIGN.md §5): user's own AI API keys, AES-GCM encrypted
-- with the BYOK_MASTER_KEY worker secret; never stored or logged in plaintext.
CREATE TABLE IF NOT EXISTS ai_providers (
  id          INTEGER PRIMARY KEY,
  profile_id  INTEGER NOT NULL,
  provider    TEXT NOT NULL,                      -- anthropic|mistral|openai
  key_b64     TEXT NOT NULL,                      -- base64(iv || AES-GCM ciphertext)
  model       TEXT,                               -- optional model override (NULL = built-in default)
  is_default  INTEGER NOT NULL DEFAULT 0,         -- 1 = used for drafts unless ?provider= says otherwise
  updated_at  INTEGER NOT NULL,
  UNIQUE (profile_id, provider)
);

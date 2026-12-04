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
  title       TEXT NOT NULL,
  raw_ref     TEXT,                      -- R2 key of archived raw payload
  PRIMARY KEY (board, job_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_hash ON jobs(repost_hash);
CREATE INDEX IF NOT EXISTS idx_jobs_tier ON jobs(tier, last_seen);

CREATE TABLE IF NOT EXISTS scores (
  job_hash       TEXT NOT NULL,
  profile_id     INTEGER NOT NULL,
  fit            INTEGER NOT NULL,     -- role matches profile query + level
  quality        INTEGER NOT NULL,     -- worth applying to at all (pay, company strength)
  quality_flags  TEXT NOT NULL DEFAULT '[]',  -- e.g. ["pay-below-floor","acquired"]
  extracted_json TEXT NOT NULL,         -- includes pay_hint{currency,range,basis}
  model          TEXT NOT NULL,
  scored_at       INTEGER NOT NULL,
  PRIMARY KEY (job_hash, profile_id)
);

CREATE TABLE IF NOT EXISTS drafts (
  id            INTEGER PRIMARY KEY,
  profile_id    INTEGER NOT NULL,
  job_hash      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'drafted',  -- drafted only; submission is the user's action
  html          TEXT NOT NULL,
  pdf_r2_key    TEXT,
  answers_json  TEXT,
  created_at    INTEGER NOT NULL
);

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

CREATE TABLE IF NOT EXISTS runs (
  id         INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  kind       TEXT NOT NULL,                -- cron | queue-batch | manual
  companies  INTEGER,
  messages   INTEGER,
  bytes      INTEGER,
  notes      TEXT
);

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
  created_at INTEGER NOT NULL,
  since      INTEGER NOT NULL,             -- window is (since, until_at] on jobs.first_seen
  markdown   TEXT NOT NULL,
  until_at   INTEGER,                      -- NULL on digests built before scrape rounds
  round_id   INTEGER                       -- scrape_rounds.id that produced it
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_digests_round ON digests(round_id) WHERE round_id IS NOT NULL;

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

-- Application tracker: the pipeline's ground truth (DESIGN.md step 6).
-- One row per (profile, job); the user always presses Submit.
CREATE TABLE IF NOT EXISTS applications (
  id          INTEGER PRIMARY KEY,
  profile_id  INTEGER NOT NULL,
  job_hash    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'interested',  -- interested|drafted|applied|interviewing|offer|rejected|withdrawn
  notes       TEXT,
  applied_at  INTEGER,
  updated_at  INTEGER NOT NULL,
  UNIQUE (profile_id, job_hash)
);
CREATE TABLE IF NOT EXISTS application_events (
  id          INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  status      TEXT NOT NULL,
  at          INTEGER NOT NULL
);

-- BYOK provider keys (DESIGN.md §5): user's own AI API keys, AES-GCM encrypted
-- with the BYOK_MASTER_KEY worker secret; never stored or logged in plaintext.
CREATE TABLE IF NOT EXISTS ai_providers (
  id          INTEGER PRIMARY KEY,
  profile_id  INTEGER NOT NULL,
  provider    TEXT NOT NULL,                      -- anthropic|mistral|openai
  key_b64     TEXT NOT NULL,                      -- base64(iv || AES-GCM ciphertext)
  updated_at  INTEGER NOT NULL,
  UNIQUE (profile_id, provider)
);

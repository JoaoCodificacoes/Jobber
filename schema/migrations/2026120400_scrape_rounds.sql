-- Topic 4.7: build the digest only after every company of a cron run settles.
-- Apply once to an existing D1 (fresh databases get this from schema.sql):
--   cd worker && npx wrangler d1 execute jobber-pipeline --remote --file ../schema/migrations/2026120400_scrape_rounds.sql
-- The ALTER TABLE statements are not idempotent: run this file exactly once.

CREATE TABLE IF NOT EXISTS scrape_rounds (
  id                 INTEGER PRIMARY KEY,
  started_at         INTEGER NOT NULL,
  expected           INTEGER NOT NULL,
  done               INTEGER NOT NULL DEFAULT 0,
  failed             INTEGER NOT NULL DEFAULT 0,
  digest_enqueued_at INTEGER,
  digest_built_at    INTEGER
);

CREATE TABLE IF NOT EXISTS scrape_round_items (
  round_id   INTEGER NOT NULL REFERENCES scrape_rounds(id),
  company_id INTEGER NOT NULL,
  outcome    TEXT NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (round_id, company_id)
);

ALTER TABLE digests ADD COLUMN until_at INTEGER;
ALTER TABLE digests ADD COLUMN round_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_digests_round ON digests(round_id) WHERE round_id IS NOT NULL;

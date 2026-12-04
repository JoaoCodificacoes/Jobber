-- Index review (topic 4.3): add indexes matching the real query shapes in
-- worker/src/index.ts; drop idx_jobs_tier(tier, last_seen), which no query uses.
-- Apply once: wrangler d1 execute <DB> --remote --file=schema/migrations/2612041200_add_query_indexes.sql
-- (all statements are idempotent).

-- Every listing/digest/chat filter is `WHERE j.first_seen > ?`; /jobs and the
-- digest also filter by tier, and scoreCatchup orders by (tier, first_seen).
CREATE INDEX IF NOT EXISTS idx_jobs_first_seen ON jobs(first_seen);
CREATE INDEX IF NOT EXISTS idx_jobs_tier_first_seen ON jobs(tier, first_seen);
DROP INDEX IF EXISTS idx_jobs_tier;

-- backfillCategories: WHERE categories = '[]' (tiny partial index; rows leave
-- it as soon as they are classified).
CREATE INDEX IF NOT EXISTS idx_jobs_uncategorized ON jobs(board) WHERE categories = '[]';

-- runs: latest digest run (kind = 'digest' ORDER BY started_at DESC LIMIT 1).
CREATE INDEX IF NOT EXISTS idx_runs_kind_started ON runs(kind, started_at);

-- digests: latest digest (ORDER BY created_at DESC LIMIT 1).
CREATE INDEX IF NOT EXISTS idx_digests_created ON digests(created_at);

-- drafts / applications listings: WHERE profile_id = ? ORDER BY created_at|updated_at DESC.
CREATE INDEX IF NOT EXISTS idx_drafts_profile_created ON drafts(profile_id, created_at);
CREATE INDEX IF NOT EXISTS idx_applications_profile_updated ON applications(profile_id, updated_at);

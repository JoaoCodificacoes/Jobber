-- Digests are per profile (multi-user): each user gets their own digest per
-- scrape round, and the window watermark is tracked per profile.
-- Existing digests belong to the owner (profile 1).
ALTER TABLE digests ADD COLUMN profile_id INTEGER NOT NULL DEFAULT 1;
DROP INDEX IF EXISTS idx_digests_round;
CREATE UNIQUE INDEX IF NOT EXISTS idx_digests_round ON digests(profile_id, round_id) WHERE round_id IS NOT NULL;

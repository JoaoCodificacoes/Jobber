-- Board-provided posting date (Ashby publishedAt, Lever createdAt,
-- Greenhouse updated_at). NULL when the board does not expose one; the UI
-- falls back to first_seen (scrape date). Existing rows stay NULL and are
-- backfilled on the next scrape via the upsert's COALESCE.
ALTER TABLE jobs ADD COLUMN published_at INTEGER;

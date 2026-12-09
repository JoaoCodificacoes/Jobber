-- run 6
SELECT 'published_at_coverage' AS q;
SELECT COUNT(*) AS total, SUM(CASE WHEN published_at IS NOT NULL THEN 1 ELSE 0 END) AS with_date, SUM(CASE WHEN published_at IS NULL THEN 1 ELSE 0 END) AS without_date FROM jobs;

SELECT 'published_at_by_board' AS q;
SELECT substr(board, 1, instr(board, ':') - 1) AS board_type, COUNT(*) AS n, SUM(CASE WHEN published_at IS NOT NULL THEN 1 ELSE 0 END) AS with_date FROM jobs GROUP BY board_type ORDER BY n DESC;

SELECT 'metadata_gaps' AS q;
SELECT COUNT(*) AS total, SUM(CASE WHEN tier IS NULL THEN 1 ELSE 0 END) AS no_tier, SUM(CASE WHEN level IS NULL THEN 1 ELSE 0 END) AS no_level, SUM(CASE WHEN categories = '[]' THEN 1 ELSE 0 END) AS no_categories, SUM(CASE WHEN city IS NULL OR city = '' THEN 1 ELSE 0 END) AS no_city FROM jobs WHERE first_seen > strftime('%s','now') - 30*86400;

SELECT 'level_dist' AS q;
SELECT level, COUNT(*) AS n FROM jobs GROUP BY level;

SELECT 'category_empty_versions' AS q;
SELECT categories_version, COUNT(*) AS n FROM jobs GROUP BY categories_version;

SELECT 'last_rounds' AS q;
SELECT id, started_at, expected, done, failed, digest_built_at FROM scrape_rounds ORDER BY id DESC LIMIT 3;

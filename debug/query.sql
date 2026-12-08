SELECT 'rounds' AS q;
SELECT id, started_at, expected, done, failed, digest_enqueued_at, digest_built_at FROM scrape_rounds ORDER BY id DESC LIMIT 10;

SELECT 'elevenlabs_jobs' AS q;
SELECT c.name, j.title, j.city, j.country, j.level, j.first_seen, j.uid FROM jobs j JOIN companies c ON CAST(c.board_type || ':' || c.slug AS TEXT) = j.board WHERE c.name = 'ElevenLabs' ORDER BY j.first_seen DESC LIMIT 30;

SELECT 'jobs_per_company_top' AS q;
SELECT c.name, COUNT(*) AS n FROM jobs j JOIN companies c ON CAST(c.board_type || ':' || c.slug AS TEXT) = j.board GROUP BY c.name ORDER BY n DESC LIMIT 20;

SELECT 'jobs_total_last30d' AS q;
SELECT COUNT(*) AS total, SUM(CASE WHEN first_seen > strftime('%s','now') - 30*86400 THEN 1 ELSE 0 END) AS last30d FROM jobs;

SELECT 'recent_runs' AS q;
SELECT id, kind, notes FROM runs ORDER BY id DESC LIMIT 40;
-- run 2

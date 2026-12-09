-- run 7
SELECT 'published_at_coverage' AS q;
SELECT COUNT(*) AS total, SUM(CASE WHEN published_at IS NOT NULL THEN 1 ELSE 0 END) AS with_date FROM jobs;

SELECT 'sample' AS q;
SELECT c.name, j.title, j.published_at, j.first_seen FROM jobs j JOIN companies c ON CAST(c.board_type || ':' || c.slug AS TEXT) = j.board WHERE c.name = 'ElevenLabs' AND j.published_at IS NOT NULL LIMIT 5;

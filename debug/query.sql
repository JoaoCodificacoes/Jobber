-- run 5
SELECT 'elevenlabs_firstseen' AS q;
SELECT MIN(first_seen) AS oldest, MAX(first_seen) AS newest, COUNT(*) AS n FROM jobs WHERE board = 'ashby:elevenlabs' AND categories LIKE '%"Engineering"%' AND level != 'senior';

SELECT 'newest_jobs_cutoff' AS q;
SELECT COUNT(*) AS n FROM jobs WHERE categories LIKE '%"Engineering"%' AND level != 'senior' AND first_seen > strftime('%s','now') - 30*86400;

SELECT 'first_seen_hist' AS q;
SELECT date(first_seen, 'unixepoch') AS day, COUNT(*) AS n FROM jobs WHERE categories LIKE '%"Engineering"%' AND level != 'senior' AND first_seen > strftime('%s','now') - 30*86400 GROUP BY day ORDER BY day;

-- run 4
SELECT 'categories_versions' AS q;
SELECT categories_version, COUNT(*) AS n FROM jobs GROUP BY categories_version;

SELECT 'engineering_jobs' AS q;
SELECT COUNT(*) AS n FROM jobs WHERE categories LIKE '%"Engineering"%';

SELECT 'engineering_non_senior' AS q;
SELECT COUNT(*) AS n FROM jobs WHERE categories LIKE '%"Engineering"%' AND level != 'senior' AND first_seen > strftime('%s','now') - 30*86400;

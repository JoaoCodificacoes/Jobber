-- run 3
SELECT 'elevenlabs_engineer_jobs' AS q;
SELECT title, city, country, level, first_seen FROM jobs WHERE board = 'ashby:elevenlabs' AND (title LIKE '%ngineer%' OR title LIKE '%developer%');

SELECT 'jobs_by_level' AS q;
SELECT level, COUNT(*) AS n FROM jobs GROUP BY level ORDER BY n DESC;

SELECT 'scores_per_profile' AS q;
SELECT profile_id, COUNT(*) AS n FROM scores GROUP BY profile_id;

SELECT 'users_profiles' AS q;
SELECT u.id AS user_id, u.is_admin, p.id AS profile_id FROM users u LEFT JOIN profiles p ON p.user_id = u.id;

SELECT 'round5_items_failures' AS q;
SELECT company_id, outcome, at FROM scrape_round_items WHERE round_id = 5 AND outcome = 'failed';

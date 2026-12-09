SELECT 'cv_failed_runs' AS q;
SELECT id, started_at, kind, substr(notes, 1, 400) AS note FROM runs WHERE kind = 'cv-upload-failed' ORDER BY id DESC LIMIT 5;
SELECT 'recent_runs' AS q;
SELECT id, started_at, kind, substr(notes, 1, 120) AS note FROM runs ORDER BY id DESC LIMIT 10;

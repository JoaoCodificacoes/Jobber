-- Stable job key (review topic 1.4).
--
-- applications/drafts used to reference jobs.repost_hash, which changes when a
-- posting's title/location/level changes (tracked items vanished from the
-- /applications and /drafts JOINs) and is shared by identical postings on one
-- board (duplicated rows in the JOINs). This migration:
--   1. adds jobs.uid = board || '|' || job_id (generated, UNIQUE),
--   2. rebuilds applications with job_uid + UNIQUE(profile_id, job_uid)
--      (SQLite cannot drop the old UNIQUE(profile_id, job_hash) in place),
--   3. adds drafts.job_uid,
--   backfilling job_uid from the job row that currently carries job_hash.
-- scores stay keyed by repost_hash (reposts are intentionally rescored).
--
-- Apply ONCE, before deploying the worker that reads job_uid:
--   cd worker && npx wrangler d1 execute jobber --remote --file ../schema/migrations/2026120400_stable_job_key.sql
--
-- Written to be safe whether or not the file runs inside one transaction and
-- with foreign keys enforced (D1 default): the FK parent (applications) is only
-- dropped after its child table (application_events) is set aside.
--
-- Backfill rule: if several jobs share the hash (identical postings), the one
-- seen most recently wins. Rows whose hash already matches no job (the posting
-- changed before this migration) keep job_uid NULL; they were already hidden
-- and cannot be recovered from the hash. Inspect them afterwards with:
--   SELECT * FROM applications WHERE job_uid IS NULL;
--   SELECT id, job_hash, created_at FROM drafts WHERE job_uid IS NULL;

-- 1. jobs.uid
ALTER TABLE jobs ADD COLUMN uid TEXT GENERATED ALWAYS AS (board || '|' || job_id) VIRTUAL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_uid ON jobs(uid);

-- 2. applications: rebuild with job_uid
CREATE TABLE applications_new (
  id          INTEGER PRIMARY KEY,
  profile_id  INTEGER NOT NULL,
  job_uid     TEXT,
  job_hash    TEXT,
  status      TEXT NOT NULL DEFAULT 'interested',
  notes       TEXT,
  applied_at  INTEGER,
  updated_at  INTEGER NOT NULL,
  UNIQUE (profile_id, job_uid)
);
INSERT INTO applications_new (id, profile_id, job_uid, job_hash, status, notes, applied_at, updated_at)
SELECT a.id, a.profile_id,
       (SELECT j.uid FROM jobs j WHERE j.repost_hash = a.job_hash
        ORDER BY j.last_seen DESC, j.uid LIMIT 1),
       a.job_hash, a.status, a.notes, a.applied_at, a.updated_at
FROM applications a;

CREATE TABLE application_events_bak AS SELECT id, application_id, status, at FROM application_events;
DROP TABLE application_events;
DROP TABLE applications;
ALTER TABLE applications_new RENAME TO applications;
CREATE TABLE application_events (
  id          INTEGER PRIMARY KEY,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  status      TEXT NOT NULL,
  at          INTEGER NOT NULL
);
INSERT INTO application_events (id, application_id, status, at)
SELECT id, application_id, status, at FROM application_events_bak
WHERE application_id IN (SELECT id FROM applications);
DROP TABLE application_events_bak;

-- 3. drafts.job_uid
ALTER TABLE drafts ADD COLUMN job_uid TEXT;
UPDATE drafts SET job_uid = (
  SELECT j.uid FROM jobs j WHERE j.repost_hash = drafts.job_hash
  ORDER BY j.last_seen DESC, j.uid LIMIT 1
);
CREATE INDEX IF NOT EXISTS idx_drafts_job_uid ON drafts(profile_id, job_uid);

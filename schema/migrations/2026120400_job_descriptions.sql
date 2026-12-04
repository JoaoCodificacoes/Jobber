-- Store job descriptions so /draft can tailor CVs to the actual posting and
-- scoreCatchup can re-score with the real text. Keyed on the stable
-- (board, job_id) pair, not repost_hash.
CREATE TABLE IF NOT EXISTS job_descriptions (
  board       TEXT NOT NULL,             -- `${board_type}:${slug}`, same as jobs.board
  job_id      TEXT NOT NULL,
  text        TEXT NOT NULL,             -- plain text, capped at 8000 chars by the worker
  source      TEXT NOT NULL,             -- e.g. ashby:list | greenhouse:job-page
  fetched_at  INTEGER NOT NULL,          -- epoch seconds
  PRIMARY KEY (board, job_id)
);

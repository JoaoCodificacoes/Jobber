-- Expression index backing the jobs -> companies join (JOIN_COMPANY in worker/src/sql.ts).
-- Without it, queries driven from jobs scan all of `companies` for every job row.
-- Idempotent; safe to re-run.
CREATE INDEX IF NOT EXISTS idx_companies_board ON companies(CAST(board_type || ':' || slug AS TEXT));

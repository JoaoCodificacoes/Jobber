// Shared SQL fragments.

/**
 * Join a job row (alias `j`) to its company (alias `c`).
 *
 * jobs.board is "<board_type>:<slug>". The CAST(... AS TEXT) is a no-op on the
 * value (both columns are TEXT NOT NULL) but must stay: it gives the expression
 * TEXT affinity so it matches the expression index idx_companies_board
 * (schema/schema.sql) exactly. Without it SQLite applies j.board's TEXT
 * affinity to the bare concatenation and refuses the index, scanning all of
 * `companies` for every job row. Keep this text and the index in sync.
 */
export const JOIN_COMPANY = "JOIN companies c ON CAST(c.board_type || ':' || c.slug AS TEXT) = j.board";

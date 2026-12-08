-- CV facts table (DESIGN.md §6). The production D1 already has a facts table
-- (created out-of-band); IF NOT EXISTS keeps this a no-op there while giving
-- fresh databases and tests the table.
CREATE TABLE IF NOT EXISTS facts (
  profile_id  INTEGER PRIMARY KEY,
  facts_json  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

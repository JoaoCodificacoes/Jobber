-- Track which classifier version labelled each job; replaces the "null" sentinel.
-- Apply once: wrangler d1 execute <DB> --remote --file=schema/migrations/2612040900_categories_version.sql
ALTER TABLE jobs ADD COLUMN categories_version INTEGER NOT NULL DEFAULT 0;
-- Rows already labelled (including the old "null" sentinel = processed, no match) count as version 1.
UPDATE jobs SET categories_version = 1 WHERE categories != '[]';
UPDATE jobs SET categories = '[]' WHERE categories = 'null';

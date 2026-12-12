-- Phase 1: auditable three-layer fit scoring (DESIGN.md).
-- match_json: the requirements/evidence table the AI produced and code verified.
-- fit_breakdown: human-readable covered/missing/weights summary.
-- NULL for legacy rows; the UI treats missing as legacy.
ALTER TABLE scores ADD COLUMN match_json TEXT;
ALTER TABLE scores ADD COLUMN fit_breakdown TEXT;

-- Phase 3: the artifact CV (live editing).
-- edit_ops: accepted op log (JSON array of EditOp).
-- base_html: pre-edit snapshot (revert/diff forever).
ALTER TABLE drafts ADD COLUMN edit_ops TEXT;
ALTER TABLE drafts ADD COLUMN base_html TEXT;

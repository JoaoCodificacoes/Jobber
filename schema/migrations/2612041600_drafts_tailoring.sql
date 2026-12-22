-- Phase 2: CV tailoring (coverage optimizer + skills patch).
-- tailoring_json: {skills_order, skills_promotions, selected_bullets, coverage, summary}
-- facts_root: sha-256 of facts_json at draft time (audit anchor).
ALTER TABLE drafts ADD COLUMN tailoring_json TEXT;
ALTER TABLE drafts ADD COLUMN facts_root TEXT;

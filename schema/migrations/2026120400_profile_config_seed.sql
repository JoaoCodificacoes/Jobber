-- Seed profile 1's search config (query, roles, levels, exclude_levels, tiers,
-- dealbreakers) from the former hardcoded DEFAULT_PROFILE in worker/src/ai.ts.
-- Data-only migration; no table changes. Idempotent and safe to re-run.
--
-- profiles.user_id is NOT NULL REFERENCES users(id), so a profile row can only
-- be created when a user exists. If the users table is empty this migration
-- inserts nothing and the worker keeps using DEFAULT_PROFILE as fallback; the
-- first PUT /profile after a users row exists will create profile 1.

-- 1) Existing profile 1 with an empty config: fill it in.
UPDATE profiles
SET config_json = '{"query":"payments / fintech engineering roles (billing, payouts, money movement, ledgers), junior or new grad","roles":["payments","billing","payouts","money movement","ledger","fintech","psp","checkout"],"levels":["junior","new grad","graduate","entry level","early career","mid"],"exclude_levels":["senior","staff","principal","lead","manager","director"],"tiers":["A","B","C"],"dealbreakers":["US-only location","security clearance required","internship-only"]}'
WHERE id = 1 AND (config_json IS NULL OR TRIM(config_json) IN ('', '{}'));

-- 2) Existing profile 1 holding other keys (e.g. cv_facts_ref) but no search
--    fields yet: merge the defaults in, keeping the other keys.
UPDATE profiles
SET config_json = json_patch(config_json, '{"query":"payments / fintech engineering roles (billing, payouts, money movement, ledgers), junior or new grad","roles":["payments","billing","payouts","money movement","ledger","fintech","psp","checkout"],"levels":["junior","new grad","graduate","entry level","early career","mid"],"exclude_levels":["senior","staff","principal","lead","manager","director"],"tiers":["A","B","C"],"dealbreakers":["US-only location","security clearance required","internship-only"]}')
WHERE id = 1 AND json_valid(config_json) AND json_extract(config_json, '$.query') IS NULL;

-- 3) No profile 1 yet: create it owned by the first user, only if a user exists.
INSERT INTO profiles (id, user_id, config_json)
SELECT 1, (SELECT MIN(id) FROM users), '{"query":"payments / fintech engineering roles (billing, payouts, money movement, ledgers), junior or new grad","roles":["payments","billing","payouts","money movement","ledger","fintech","psp","checkout"],"levels":["junior","new grad","graduate","entry level","early career","mid"],"exclude_levels":["senior","staff","principal","lead","manager","director"],"tiers":["A","B","C"],"dealbreakers":["US-only location","security clearance required","internship-only"]}'
WHERE NOT EXISTS (SELECT 1 FROM profiles WHERE id = 1)
  AND EXISTS (SELECT 1 FROM users);

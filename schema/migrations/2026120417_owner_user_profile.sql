-- Profile scoping (DESIGN.md §7): requests are now scoped to the caller's
-- profile, resolved as clerk_user_id -> users.id -> profiles.id. Existing data
-- (applications, drafts, facts, ai_providers, scores) all lives on profile 1,
-- so the owner must be users.id 1 / profiles.id 1 and admin.
--
-- Idempotent. The clerk_user_id placeholder never matches a real Clerk subject
-- (those start with "user_"), so nobody can sign in as the owner until step 2.
--
-- 1) Apply (from worker/):
--      npx wrangler d1 execute jobber --remote --file ../schema/migrations/2026120417_owner_user_profile.sql
-- 2) Bind your Clerk user id (Clerk dashboard -> Users -> your user -> "user_..."):
--      npx wrangler d1 execute jobber --remote --command "UPDATE users SET clerk_user_id = 'user_XXXXXXXX' WHERE id = 1"

INSERT OR IGNORE INTO users (id, clerk_user_id, display_name, is_admin, created_at)
VALUES (1, 'owner-placeholder-set-me', 'owner', 1, CAST(strftime('%s', 'now') AS INTEGER));

-- If a users row 1 already existed, make sure it is the admin.
UPDATE users SET is_admin = 1 WHERE id = 1;

INSERT OR IGNORE INTO profiles (id, user_id, config_json) VALUES (1, 1, '{}');

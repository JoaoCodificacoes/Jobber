-- Per-provider model override and default-provider flag (BYOK).
ALTER TABLE ai_providers ADD COLUMN model TEXT;
ALTER TABLE ai_providers ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;

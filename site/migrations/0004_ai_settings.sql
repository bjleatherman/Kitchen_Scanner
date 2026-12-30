-- A household's own keys for AI companies, encrypted with the TOKEN_KEY secret.
CREATE TABLE ai_keys (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  company TEXT NOT NULL,              -- as in site/src/photo-reader/models.ts, such as 'Claude'
  key TEXT NOT NULL,
  ending TEXT NOT NULL,               -- the last 4 characters, to tell keys apart
  problem TEXT,                       -- why the company last turned it down; null when it works
  added_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, company)
);

-- The models that read its photos, in order, separated by commas. Null means the site's own
-- choice (PHOTO_READERS), and empty means that photos aren't read.
ALTER TABLE households ADD COLUMN photo_readers TEXT;

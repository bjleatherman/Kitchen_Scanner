-- Photos read by the AI today, per household. Not counted from photo_readings, because those rows
-- go away once a scan is dealt with.
CREATE TABLE photo_counts (
  household_id TEXT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  day INTEGER NOT NULL,               -- days since 1970, UTC
  photos INTEGER NOT NULL
);

-- Whose Kroger login and AI key these are, so that they leave together with that person. Null when
-- it isn't known.
ALTER TABLE kroger_auth ADD COLUMN added_by TEXT;
ALTER TABLE ai_keys ADD COLUMN added_by TEXT;
UPDATE kroger_auth SET added_by = (SELECT MAX(id) FROM users u WHERE u.household_id = kroger_auth.household_id
  HAVING COUNT(*) = 1);
UPDATE ai_keys SET added_by = (SELECT MAX(id) FROM users u WHERE u.household_id = ai_keys.household_id
  HAVING COUNT(*) = 1);

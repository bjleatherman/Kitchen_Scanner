-- What the AI read from the photo of an unknown item. A person always confirms it.
CREATE TABLE photo_readings (
  household_id TEXT NOT NULL,
  scan_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'waiting',      -- being read now, or to be tried again
    'done',
    'failed')),     -- given up; a person can ask for another try
  tries INTEGER NOT NULL DEFAULT 0,
  reading TEXT,                       -- JSON: the Reading in site/src/photo-reader/prompt.ts
  reader TEXT,                        -- which model, and which version of the prompt
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, scan_id),
  FOREIGN KEY (household_id, scan_id) REFERENCES scans(household_id, id) ON DELETE CASCADE
);
CREATE INDEX photo_readings_by_state ON photo_readings (state, updated_at);

-- Brand, product, flavor, size and so on, as the household confirmed them. JSON, like above.
ALTER TABLE items ADD COLUMN details TEXT;

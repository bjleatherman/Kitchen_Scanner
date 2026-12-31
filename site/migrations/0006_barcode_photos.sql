-- The picture of a barcode that couldn't be read. scan_photos holds the front of the same package.
CREATE TABLE barcode_photos (
  household_id TEXT NOT NULL,
  scan_id TEXT NOT NULL,
  jpeg BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, scan_id),
  FOREIGN KEY (household_id, scan_id) REFERENCES scans(household_id, id) ON DELETE CASCADE
);

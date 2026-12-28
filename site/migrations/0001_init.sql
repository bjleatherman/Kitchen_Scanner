-- Barcodes and Kroger IDs are both 13-digit text that look alike. Never mix the columns up,
-- and never store either as a number, because that drops the leading zeros.

CREATE TABLE items (
  gtin TEXT PRIMARY KEY,              -- standard barcode: 13 digits, or 14 for a case code
  name TEXT,
  brand TEXT,
  size TEXT,
  image_url TEXT,
  source TEXT,                        -- kroger | openfoodfacts | upcitemdb | user
  buy_mode TEXT NOT NULL DEFAULT 'kroger' CHECK (buy_mode IN ('kroger', 'list')),
  kroger_checked_at INTEGER,          -- null until Kroger has answered for this barcode
  names_checked_at INTEGER,           -- null until the backup databases have answered
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- What to buy when an item runs out. Kept apart from items so other stores can be added later.
CREATE TABLE store_products (
  gtin TEXT NOT NULL REFERENCES items(gtin) ON DELETE CASCADE,
  store TEXT NOT NULL,                -- 'kroger'
  product_id TEXT NOT NULL,           -- Kroger ID: the barcode without its check digit, padded to 13
  name TEXT NOT NULL,
  size TEXT,
  chosen_by TEXT NOT NULL CHECK (chosen_by IN ('exact', 'user')),
  PRIMARY KEY (gtin, store)
);

CREATE TABLE scans (
  id TEXT PRIMARY KEY,                -- made by the board, so a resend is recognised
  gtin TEXT,                          -- null when no barcode could be read
  raw_code TEXT,
  scanned_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'processing',   -- being worked on right now
    'queued',       -- an outside service was down; the site retries by itself
    'added',        -- Kroger accepted it
    'listed',       -- on the list of things to buy elsewhere
    'repeat',       -- same barcode again within the cooldown
    'needs_you',    -- waiting for a person to pick a product
    'failed',       -- definitely not in the cart
    'check_cart',   -- may or may not be in the cart; never retried automatically
    'dismissed')),
  detail TEXT,
  product_id TEXT,
  product_name TEXT,
  updated_at INTEGER NOT NULL,
  bought_at INTEGER
);
CREATE INDEX scans_by_time ON scans (scanned_at DESC);
CREATE INDEX scans_by_status ON scans (status, updated_at);
CREATE INDEX scans_by_gtin ON scans (gtin, scanned_at);

-- D1 allows 2 MB a row. Photos are kept only while a scan needs them.
CREATE TABLE scan_photos (
  scan_id TEXT PRIMARY KEY REFERENCES scans(id) ON DELETE CASCADE,
  jpeg BLOB NOT NULL
);

CREATE TABLE kroger_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  needs_reconnect INTEGER NOT NULL DEFAULT 0,
  connected_at INTEGER NOT NULL
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE device_status (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_seen INTEGER NOT NULL,
  firmware TEXT,
  rssi INTEGER,
  queue_length INTEGER,
  uptime_s INTEGER
);

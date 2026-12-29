-- Everything a customer creates belongs to a household, and every query must filter by
-- household_id. The only shared table is catalog, which holds nothing entered by a customer.
--
-- Barcodes and Kroger IDs are both 13-digit text that look alike. Never mix the columns up,
-- and never store either as a number, because that drops the leading zeros.

CREATE TABLE households (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- A person belongs to exactly one household.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  google_sub TEXT NOT NULL UNIQUE,    -- Google's permanent ID. Email addresses can change hands.
  email TEXT NOT NULL,
  name TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX users_by_household ON users (household_id);

-- Tokens and codes are stored only as SHA-256 hashes, so a database leak does not expose them.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_by_user ON sessions (user_id);

CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  invited_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE scanners (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  last_seen INTEGER,
  firmware TEXT,
  rssi INTEGER,
  queue_length INTEGER
);
CREATE INDEX scanners_by_household ON scanners (household_id);

-- Short-lived codes that a new scanner trades for its own token.
CREATE TABLE pairing_codes (
  code_hash TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- What the public databases say about a barcode. Shared, so each barcode is looked up once.
CREATE TABLE catalog (
  gtin TEXT PRIMARY KEY,              -- standard barcode: 13 digits, or 14 for a case code
  name TEXT,
  brand TEXT,
  size TEXT,
  image_url TEXT,
  source TEXT,                        -- kroger | openfoodfacts | upcitemdb
  kroger_id TEXT,                     -- set only for an exact match
  kroger_checked_at INTEGER,          -- null until Kroger has answered for this barcode
  names_checked_at INTEGER            -- null until the backup databases have answered
);

-- A household's own choices about a barcode.
CREATE TABLE items (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  gtin TEXT NOT NULL,
  name TEXT,                          -- their own name for it, if they gave one
  buy_mode TEXT NOT NULL DEFAULT 'kroger' CHECK (buy_mode IN ('kroger', 'list')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, gtin)
);

-- A product the household picked by hand. Overrides the catalog's exact match.
-- Kept apart from items so other stores can be added later.
CREATE TABLE store_products (
  household_id TEXT NOT NULL,
  gtin TEXT NOT NULL,
  store TEXT NOT NULL,                -- 'kroger'
  product_id TEXT NOT NULL,           -- Kroger ID: the barcode without its check digit, padded to 13
  name TEXT NOT NULL,
  size TEXT,
  PRIMARY KEY (household_id, gtin, store),
  FOREIGN KEY (household_id, gtin) REFERENCES items(household_id, gtin) ON DELETE CASCADE
);

CREATE TABLE scans (
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  id TEXT NOT NULL,                   -- made by the board, so a resend is recognised
  scanner_id TEXT REFERENCES scanners(id) ON DELETE SET NULL,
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
  bought_at INTEGER,
  PRIMARY KEY (household_id, id)      -- by household, so one can't collide with another's IDs
);
CREATE INDEX scans_by_time ON scans (household_id, scanned_at DESC);
CREATE INDEX scans_by_gtin ON scans (household_id, gtin, scanned_at);
CREATE INDEX scans_by_status ON scans (status, updated_at);

-- D1 allows 2 MB a row. Photos are deleted once the scan is dealt with, or after 30 days.
CREATE TABLE scan_photos (
  household_id TEXT NOT NULL,
  scan_id TEXT NOT NULL,
  jpeg BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, scan_id),
  FOREIGN KEY (household_id, scan_id) REFERENCES scans(household_id, id) ON DELETE CASCADE
);

-- Tokens here are encrypted with the TOKEN_KEY secret.
CREATE TABLE kroger_auth (
  household_id TEXT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  needs_reconnect INTEGER NOT NULL DEFAULT 0,
  connected_at INTEGER NOT NULL
);

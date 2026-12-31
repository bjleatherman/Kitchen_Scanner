-- Cloudflare counts every row that a query reads or writes against a daily limit, index rows too.

-- What waits for a person or is still to be bought. The old index was by status alone, so counting
-- one household's cart read the scans of every household.
DROP INDEX scans_by_status;
CREATE INDEX scans_by_state ON scans (status, bought_at, household_id, scanned_at);

-- Barcodes the 5-minute job still has to look up. Usually none, so it no longer reads the whole catalog.
CREATE INDEX catalog_nameless ON catalog (gtin) WHERE name IS NULL AND names_checked_at IS NULL;
CREATE INDEX catalog_unseen ON catalog (gtin)
  WHERE name IS NOT NULL AND image_url IS NULL AND pictures_checked_at IS NULL;

-- The same table, stored so that saving a product writes one row instead of three. It only ever
-- holds the last half hour's answers from Kroger, so nothing is lost by starting it empty.
DROP TABLE stock;
CREATE TABLE stock (
  location_id TEXT NOT NULL,
  product_id TEXT NOT NULL,           -- Kroger ID, as in store_products
  listed INTEGER NOT NULL,            -- 0 when Kroger returned nothing for it at this store
  level TEXT,                         -- HIGH | LOW | TEMPORARILY_OUT_OF_STOCK
  pickup INTEGER,
  delivery INTEGER,
  in_store INTEGER,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (location_id, product_id)
) WITHOUT ROWID;

-- A household's own picture of an item. Private to it, unlike everything in catalog.
CREATE TABLE item_photos (
  household_id TEXT NOT NULL,
  gtin TEXT NOT NULL,
  jpeg BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, gtin),
  FOREIGN KEY (household_id, gtin) REFERENCES items(household_id, gtin) ON DELETE CASCADE
);

-- What Kroger says about its own products. Shared, and holds nothing entered by a customer.
-- Unlike catalog it also covers products that were picked by hand for another barcode.
CREATE TABLE kroger_products (
  product_id TEXT PRIMARY KEY,
  size TEXT,
  image_url TEXT
);
INSERT INTO kroger_products
  SELECT kroger_id, MAX(size), MAX(image_url) FROM catalog WHERE kroger_id IS NOT NULL GROUP BY kroger_id;

-- Picture addresses from a backup database that haven't been tried yet, as a JSON list.
ALTER TABLE catalog ADD COLUMN pictures TEXT;
ALTER TABLE catalog ADD COLUMN pictures_checked_at INTEGER;  -- null until every source has been tried
-- UPCitemdb's pictures were saved without being tried, and many shops have since moved theirs.
UPDATE catalog SET pictures = json_array(image_url), image_url = NULL
  WHERE source = 'upcitemdb' AND image_url IS NOT NULL;

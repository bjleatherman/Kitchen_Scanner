-- Which Kroger-family store a household orders from, and how it gets its groceries.
CREATE TABLE kroger_store (
  household_id TEXT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL,          -- Kroger's 8-character store ID, kept as text
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  fulfillment TEXT NOT NULL DEFAULT 'pickup' CHECK (fulfillment IN ('pickup', 'delivery'))
);

-- What Kroger last said about a product at a store. Only a short-lived copy, shared by every
-- household that uses the store, because all of them share one daily allowance of Kroger calls.
-- For the yes/no columns, null means Kroger didn't say.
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
);
CREATE INDEX stock_by_age ON stock (checked_at);

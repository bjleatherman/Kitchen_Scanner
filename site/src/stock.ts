import { MINUTE, type Env } from "./env";
import {
  krogerConfigured, KrogerUnavailable, productsAtStore, searchByName, type KrogerProduct, type KrogerStore, type StoreStock,
} from "./kroger";

// Whether what a household buys can be had at its store. Only ever information: a scan goes into
// the cart whatever this says, because stock can change before the order is placed.

export type Fulfillment = "pickup" | "delivery";

export interface HouseholdStore {
  location_id: string;
  name: string;
  address: string;
  fulfillment: Fulfillment;
}

export const getStore = (env: Env, household: string) =>
  env.DB.prepare("SELECT location_id, name, address, fulfillment FROM kroger_store WHERE household_id = ?")
    .bind(household)
    .first<HouseholdStore>();

/** Changing the store keeps the choice between pickup and delivery. */
export const setStore = (env: Env, household: string, s: KrogerStore) =>
  env.DB.prepare(
    `INSERT INTO kroger_store (household_id, location_id, name, address) VALUES (?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET location_id = excluded.location_id, name = excluded.name, address = excluded.address`,
  )
    .bind(household, s.id, s.name, s.address)
    .run();

export const setFulfillment = (env: Env, household: string, f: Fulfillment) =>
  env.DB.prepare("UPDATE kroger_store SET fulfillment = ? WHERE household_id = ?").bind(f, household).run();

// ---- Stock ----

const FRESH = 30 * MINUTE;
/** Enough for any real list, and few enough calls for one page. */
const MOST = 100;

type Row = Omit<StoreStock, "listed" | "pickup" | "delivery" | "in_store"> & {
  product_id: string; listed: number; pickup: number | null; delivery: number | null; in_store: number | null;
};
export type StockMap = Map<string, StoreStock>;

const yesNo = (n: number | null) => (n === null ? null : n === 1);

/** What Kroger said in the last half hour. Asks nobody. */
export async function knownStock(env: Env, store: HouseholdStore, ids: string[]): Promise<StockMap> {
  // As one JSON value, because D1 allows only 100 values in a query.
  const { results } = await env.DB.prepare(
    `SELECT product_id, listed, level, pickup, delivery, in_store FROM stock
     WHERE location_id = ? AND product_id IN (SELECT value FROM json_each(?)) AND checked_at > ?`,
  )
    .bind(store.location_id, JSON.stringify(ids), Date.now() - FRESH)
    .all<Row>();
  return new Map(
    results.map((r) => [
      r.product_id,
      {
        listed: r.listed === 1, level: r.level,
        pickup: yesNo(r.pickup), delivery: yesNo(r.delivery), in_store: yesNo(r.in_store),
      },
    ]),
  );
}

async function save(env: Env, store: HouseholdStore, stock: StockMap): Promise<void> {
  if (!stock.size) return;
  const now = Date.now();
  await env.DB.batch(
    [...stock].map(([id, s]) =>
      env.DB.prepare("INSERT OR REPLACE INTO stock VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(store.location_id, id, s.listed, s.level, s.pickup, s.delivery, s.in_store, now),
    ),
  );
}

/** Asks Kroger about whatever isn't known yet. Products it couldn't check are left out. */
export async function checkStock(env: Env, store: HouseholdStore, ids: string[]): Promise<StockMap> {
  const wanted = [...new Set(ids)].slice(0, MOST);
  const known = await knownStock(env, store, wanted);
  const missing = wanted.filter((id) => !known.has(id));
  if (!missing.length || !krogerConfigured(env)) return known;
  try {
    const found = await productsAtStore(env, store.location_id, missing);
    await save(env, store, found);
    return new Map([...known, ...found]);
  } catch (e) {
    if (!(e instanceof KrogerUnavailable)) throw e;
    return known;
  }
}

/** Looks up one product ahead of time, so that the next page already has the answer. */
export async function warmStock(env: Env, household: string, productId: string | null): Promise<void> {
  const store = productId ? await getStore(env, household) : null;
  if (store) await checkStock(env, store, [productId!]);
}

/** A name search that, once a store is chosen, covers only what that store sells. */
export async function searchAtStore(env: Env, store: HouseholdStore | null, term: string): Promise<KrogerProduct[]> {
  const results = await searchByName(env, term, store?.location_id);
  if (store) await save(env, store, new Map(results.map((p) => [p.id, p.stock])));
  return results;
}

/** Old rows are never shown, so this only saves space. */
export const forgetOldStock = (env: Env) =>
  env.DB.prepare("DELETE FROM stock WHERE checked_at < ?").bind(Date.now() - FRESH);

// ---- In words ----

export interface Availability {
  label: string;
  tone: "good" | "warn" | "bad" | "dim";
  /** It probably can't be ordered the way this household orders. */
  trouble: boolean;
}

export function availability(s: StoreStock | undefined, how: Fulfillment): Availability {
  if (!s) return { label: "Couldn't check stock", tone: "dim", trouble: false };
  if (!s.listed) return { label: "Not sold at your store", tone: "bad", trouble: true };
  if (s.level === "TEMPORARILY_OUT_OF_STOCK") return { label: "Out of stock", tone: "bad", trouble: true };
  if (s[how] === false) {
    const other: Fulfillment = how === "pickup" ? "delivery" : "pickup";
    const instead = s[other] ? `, only ${other}` : s.in_store ? ", only in the store" : "";
    return { label: `Not available for ${how}${instead}`, tone: "bad", trouble: true };
  }
  if (s.level === "LOW") return { label: "Low stock", tone: "warn", trouble: false };
  if (s.level === "HIGH") return { label: "In stock", tone: "good", trouble: false };
  return { label: "Stock unknown", tone: "dim", trouble: false };
}

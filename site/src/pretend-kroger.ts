import { sha256 } from "./crypto";
import type { Env } from "./env";

// Used only by the test site. Answers like Kroger's servers would, and writes "cart adds" to a
// table in the test database. Nothing in this file can reach a real cart: the only requests it
// passes on to Kroger are product searches, and only if the test site was given its own Kroger ID.

export const MODES = {
  working: "Everything works",
  search_down: "Product search is down",
  cart_unclear: "Cart gives no clear answer",
  cart_refuses: "Cart refuses the item",
  signed_out: "Kroger has signed you out",
} as const;
export type Mode = keyof typeof MODES;

const stock = (stockLevel: string | undefined, curbside = true, delivery = true) =>
  ({ inventory: stockLevel ? { stockLevel } : undefined, fulfillment: { curbside, delivery, instore: true, shiptohome: false } });

/** Barcodes and names are examples, each with a different answer about stock. No stock means not sold there. The ID is the barcode without its check digit, padded to 13. */
export const PRODUCTS = [
  { barcode: "011110417008", id: "0001111041700", name: "Pretend Milk", size: "1 gal", stock: stock("HIGH") },
  { barcode: "011110990013", id: "0001111099001", name: "Pretend Paper Towels", size: "6 rolls", stock: stock("LOW") },
  { barcode: "011110990020", id: "0001111099002", name: "Pretend Black Beans", size: "15 oz", stock: stock("TEMPORARILY_OUT_OF_STOCK") },
  { barcode: "011110990037", id: "0001111099003", name: "Pretend Dish Soap", size: "24 fl oz", stock: stock("HIGH", true, false) },
  { barcode: "011110990044", id: "0001111099004", name: "Pretend Coffee", size: "12 oz", stock: null },
];

const STORES = [
  { locationId: "PRETEND1", name: "Pretend Kroger Uptown", address: { addressLine1: "1 Example St", city: "Springfield", state: "OH", zipCode: "45501" } },
  { locationId: "PRETEND2", name: "Pretend Kroger Riverside", address: { addressLine1: "200 Sample Ave", city: "Springfield", state: "OH", zipCode: "45502" } },
];

export interface CartRow { product_id: string; name: string | null; quantity: number }

// Made here rather than in migrations/, which also run on the live database.
const TABLES = [
  "CREATE TABLE IF NOT EXISTS pretend_kroger (id INTEGER PRIMARY KEY CHECK (id = 1), mode TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS pretend_cart (
     household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
     product_id TEXT NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY (household_id, product_id))`,
];

async function db(env: Env): Promise<D1Database> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(t)));
  return env.DB;
}

export async function getMode(env: Env): Promise<Mode> {
  const mode = await (await db(env)).prepare("SELECT mode FROM pretend_kroger").first<string>("mode");
  return mode && mode in MODES ? (mode as Mode) : "working";
}

/** One setting for the whole test site, because product searches don't say who they are for. */
export async function setMode(env: Env, mode: string): Promise<void> {
  if (!Object.hasOwn(MODES, mode)) return;
  await (await db(env)).prepare("INSERT OR REPLACE INTO pretend_kroger VALUES (1, ?)").bind(mode).run();
}

export async function readCart(env: Env, household: string): Promise<CartRow[]> {
  const { results } = await (await db(env))
    .prepare(
      `SELECT p.product_id, p.quantity, (SELECT MAX(product_name) FROM scans s
         WHERE s.household_id = p.household_id AND s.product_id = p.product_id) AS name
       FROM pretend_cart p WHERE p.household_id = ? ORDER BY p.rowid`,
    )
    .bind(household)
    .all<CartRow>();
  return results;
}

/** Forgets every scan, saved item, lookup and cart add of a household. Keeps its scanners and members. */
export async function startOver(env: Env, household: string): Promise<void> {
  const d = await db(env);
  await d.batch([
    ...["scans", "items", "pretend_cart"].map((t) =>
      d.prepare(`DELETE FROM ${t} WHERE household_id = ?`).bind(household),
    ),
    // Shared by all test households, and only a cache.
    d.prepare("DELETE FROM catalog"),
    d.prepare("DELETE FROM kroger_products"),
    d.prepare("DELETE FROM stock"),
    d.prepare("DELETE FROM pretend_kroger"),
  ]);
}

const TOKEN = "pretend-";

/** Like Kroger, mentions stock only when asked about a store, and leaves out what that store doesn't sell. */
const asKrogerWrites = (products: typeof PRODUCTS, atStore: boolean) =>
  products.filter((p) => p.stock || !atStore).map((p) => ({
    productId: p.id, upc: p.id, description: p.name, brand: "Pretend",
    items: [{ size: p.size, ...(atStore && p.stock) }],
  }));

async function answer(env: Env, url: URL, init: RequestInit, realSearch: boolean): Promise<Response> {
  const mode = await getMode(env);
  const path = url.pathname;

  if (path.endsWith("/connect/oauth2/token")) {
    const form = new URLSearchParams(String(init.body));
    const grant = form.get("grant_type");
    if (grant === "client_credentials") {
      return realSearch ? fetch(url, init) : Response.json({ access_token: "pretend-app", expires_in: 1800 });
    }
    if (grant === "refresh_token" && mode === "signed_out") return new Response(null, { status: 400 });
    // The pretend sign-in page passes the household ID as the code.
    const token = grant === "refresh_token" ? form.get("refresh_token") : TOKEN + form.get("code");
    return Response.json({ access_token: token, refresh_token: token, expires_in: 1800 });
  }

  if (path.endsWith("/products") && (init.method ?? "GET") === "GET") {
    if (mode === "search_down") return new Response(null, { status: 503 });
    const atStore = url.searchParams.has("filter.locationId");
    const ids = url.searchParams.get("filter.productId")?.split(",") ?? [];
    const pretend = asKrogerWrites(PRODUCTS.filter((p) => ids.includes(p.id)), atStore);
    const others = ids.filter((id) => !PRODUCTS.some((p) => p.id === id));
    if (ids.length && (!others.length || !realSearch)) return Response.json({ data: pretend });
    if (realSearch) {
      if (others.length) url.searchParams.set("filter.productId", others.join(","));
      const res = await fetch(url, init);
      if (!pretend.length || !(res.ok || res.status === 404)) return res;
      const real = res.ok ? (await res.json<{ data?: unknown[] }>()).data : [];
      return Response.json({ data: [...pretend, ...(real ?? [])] });
    }
    const words = (url.searchParams.get("filter.term") ?? "").toLowerCase().split(" ");
    const hits = PRODUCTS.filter((p) => words.some((w) => p.name.toLowerCase().includes(w)));
    // Always offer something, so that any item can be identified.
    return Response.json({ data: asKrogerWrites(hits.length ? hits : PRODUCTS, atStore) });
  }

  if (path.endsWith("/locations")) return realSearch ? fetch(url, init) : Response.json({ data: STORES });

  if (path.endsWith("/cart/add")) {
    if (mode === "signed_out") return new Response(null, { status: 401 });
    if (mode === "cart_unclear") return new Response(null, { status: 502 });
    if (mode === "cart_refuses") return new Response(null, { status: 400 });
    const token = new Headers(init.headers).get("Authorization")?.replace(/^Bearer /, "") ?? "";
    if (!token.startsWith(TOKEN)) return new Response(null, { status: 401 });
    const { items } = JSON.parse(String(init.body)) as { items: { upc: string; quantity: number }[] };
    const d = await db(env);
    await d.batch(
      items.map((i) =>
        d.prepare(
          `INSERT INTO pretend_cart (household_id, product_id, quantity) VALUES (?, ?, ?)
           ON CONFLICT DO UPDATE SET quantity = quantity + excluded.quantity`,
        ).bind(token.slice(TOKEN.length), i.upc, i.quantity),
      ),
    );
    return new Response(null, { status: 204 });
  }

  return new Response(null, { status: 404 });
}

/** The same settings, but with the pretend Kroger in place of the real one. */
export async function withPretendKroger(env: Env): Promise<Env> {
  const realSearch = Boolean(env.KROGER_CLIENT_ID && env.KROGER_CLIENT_SECRET);
  return {
    ...env,
    KROGER_CLIENT_ID: env.KROGER_CLIENT_ID || "pretend",
    KROGER_CLIENT_SECRET: env.KROGER_CLIENT_SECRET || "pretend",
    // It only encrypts pretend Kroger tokens here, so it doesn't have to be secret.
    TOKEN_KEY: env.TOKEN_KEY || "0".repeat(64),
    // AI keys are real ones, so they need a real secret. This site always has Google's.
    AI_TOKEN_KEY: env.TOKEN_KEY || (await sha256(`ai keys ${env.GOOGLE_CLIENT_SECRET ?? ""}`)),
    KROGER: { fetch: (url, init) => answer(env, new URL(url), init, realSearch) },
  };
}

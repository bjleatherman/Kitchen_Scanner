import { decrypt, encrypt } from "./crypto";
import type { Env } from "./env";

// UNTESTED against the live service. Written from third-party copies of Kroger's docs.
// The public API can search products and add to a cart. It cannot read the cart,
// remove anything from it, or place an order.

const API = "https://api.kroger.com/v1";
const TIMEOUT_MS = 5000;

const callKroger = (env: Env, url: string, init: RequestInit) =>
  env.KROGER ? env.KROGER.fetch(url, init) : fetch(url, init);

export interface KrogerProduct {
  id: string;
  name: string;
  brand: string | null;
  size: string | null;
  imageUrl: string | null;
  /** Only meaningful when the search named a store. */
  stock: StoreStock;
}

/** What Kroger says about a product at one store. For the yes/no answers, null means it didn't say. */
export interface StoreStock {
  /** False when Kroger returned nothing for the product at this store. */
  listed: boolean;
  level: string | null;
  pickup: boolean | null;
  delivery: boolean | null;
  /** Sold there, which doesn't mean it is in stock. */
  in_store: boolean | null;
}

export interface KrogerStore { id: string; name: string; address: string }

/** Kroger was asked and could not answer. Trying again later is safe. */
export class KrogerUnavailable extends Error {}

export function krogerConfigured(env: Env): boolean {
  return Boolean(env.KROGER_CLIENT_ID && env.KROGER_CLIENT_SECRET);
}

interface TokenReply {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

class TokenRefused extends Error {}

async function requestToken(env: Env, form: Record<string, string>): Promise<TokenReply> {
  let res: Response;
  try {
    res = await callKroger(env, `${API}/connect/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${env.KROGER_CLIENT_ID}:${env.KROGER_CLIENT_SECRET}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new KrogerUnavailable("Kroger sign-in did not respond");
  }
  if (res.status === 400 || res.status === 401) {
    throw new TokenRefused(`Kroger refused the sign-in (${res.status})`);
  }
  if (!res.ok) throw new KrogerUnavailable(`Kroger sign-in error ${res.status}`);
  return res.json<TokenReply>();
}

// ---- Product search: uses the app's own credentials, no shopper sign-in ----

let appToken: { value: string; clientId: string; expiresAt: number } | null = null;

async function getAppToken(env: Env): Promise<string> {
  if (appToken && appToken.clientId === env.KROGER_CLIENT_ID && appToken.expiresAt > Date.now()) {
    return appToken.value;
  }
  try {
    const t = await requestToken(env, { grant_type: "client_credentials", scope: "product.compact" });
    appToken = {
      value: t.access_token,
      clientId: env.KROGER_CLIENT_ID!,
      expiresAt: Date.now() + (t.expires_in - 60) * 1000,
    };
    return t.access_token;
  } catch (e) {
    if (e instanceof TokenRefused) {
      throw new KrogerUnavailable("Kroger refused the app's client ID or secret");
    }
    throw e;
  }
}

interface RawProduct {
  productId?: string;
  upc?: string;
  description?: string;
  brand?: string;
  items?: {
    size?: string;
    inventory?: { stockLevel?: string };
    fulfillment?: { curbside?: boolean; delivery?: boolean; instore?: boolean };
  }[];
  images?: { perspective?: string; sizes?: { size?: string; url?: string }[] }[];
}

function toProduct(p: RawProduct): KrogerProduct | null {
  const id = p.upc ?? p.productId;
  if (!id || !p.description) return null;
  const item = p.items?.[0];
  const image = p.images?.find((i) => i.perspective === "front") ?? p.images?.[0];
  const url = (image?.sizes?.find((s) => s.size === "medium") ?? image?.sizes?.[0])?.url;
  return {
    id,
    name: p.description,
    brand: p.brand ?? null,
    size: item?.size ?? null,
    imageUrl: url?.startsWith("https://") ? url : null,
    stock: {
      listed: true,
      level: item?.inventory?.stockLevel ?? null,
      pickup: item?.fulfillment?.curbside ?? null,
      delivery: item?.fulfillment?.delivery ?? null,
      in_store: item?.fulfillment?.instore ?? null,
    },
  };
}

/** Asks for a list, as the app. Nothing found is an empty list. */
async function getList<T>(
  env: Env, path: string, params: Record<string, string>, what: string, timeoutMs = TIMEOUT_MS,
): Promise<T[]> {
  const token = await getAppToken(env);
  let res: Response;
  try {
    res = await callKroger(env, `${API}/${path}?${new URLSearchParams(params)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new KrogerUnavailable(`Kroger ${what} did not respond`);
  }
  if (res.status === 404) return [];
  if (!res.ok) {
    if (res.status === 401) appToken = null;
    throw new KrogerUnavailable(`Kroger ${what} error ${res.status}`);
  }
  return (await res.json<{ data?: T[] }>()).data ?? [];
}

async function searchProducts(env: Env, params: Record<string, string>, timeoutMs?: number): Promise<KrogerProduct[]> {
  const found = await getList<RawProduct>(env, "products", params, "product search", timeoutMs);
  const products = found.map(toProduct).filter((p) => p !== null);
  await remember(env, products);
  return products;
}

/** Keeps the size and picture of each product, to show wherever it is bought. */
async function remember(env: Env, products: Pick<KrogerProduct, "id" | "size" | "imageUrl">[]): Promise<void> {
  if (!products.length) return;
  await env.DB.batch(
    products.map((p) =>
      env.DB.prepare(
        `INSERT INTO kroger_products (product_id, size, image_url) VALUES (?, ?, ?)
         ON CONFLICT DO UPDATE SET size = COALESCE(excluded.size, size), image_url = COALESCE(excluded.image_url, image_url)
         WHERE excluded.size IS NOT size OR excluded.image_url IS NOT image_url`,
      ).bind(p.id, p.size, p.imageUrl),
    ),
  ).catch((e) => console.error("Remembering Kroger's products failed", e));
}

/** Asks about products that were picked before their pictures were kept. */
export async function fillInProducts(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT product_id FROM store_products p WHERE store = 'kroger'
       AND NOT EXISTS (SELECT 1 FROM kroger_products k WHERE k.product_id = p.product_id) LIMIT 10`,
  ).all<{ product_id: string }>();
  const ids = results.map((r) => r.product_id);
  if (!ids.length || !krogerConfigured(env)) return;
  try {
    const found = await searchProducts(env, { "filter.productId": ids.join(",") });
    // Those that Kroger no longer sells are noted too, so that they aren't asked about again.
    await remember(env, ids.filter((id) => !found.some((p) => p.id === id)).map((id) => ({ id, size: null, imageUrl: null })));
  } catch (e) {
    if (!(e instanceof KrogerUnavailable)) throw e;
  }
}

/** Returns the product only when Kroger's ID is exactly the one asked for. */
export async function findExact(env: Env, id: string): Promise<KrogerProduct | null> {
  const found = await searchProducts(env, { "filter.productId": id });
  return found.find((p) => p.id === id) ?? null;
}

/** Stock for each product, all from one store. A product Kroger doesn't return isn't sold there. */
export async function productsAtStore(env: Env, locationId: string, ids: string[]): Promise<Map<string, StoreStock>> {
  // Ten at a time, because Kroger returns ten results a page and may ignore a higher limit here.
  const groups = Array.from({ length: Math.ceil(ids.length / 10) }, (_, i) => ids.slice(i * 10, i * 10 + 10));
  const found = await Promise.all(
    groups.map((g) =>
      // A page is waiting for this, and can do without it.
      searchProducts(env, { "filter.productId": g.join(","), "filter.locationId": locationId }, 3000),
    ),
  );
  const nowhere: StoreStock = { listed: false, level: null, pickup: null, delivery: null, in_store: null };
  const byId = new Map(found.flat().map((p) => [p.id, p.stock]));
  return new Map(ids.map((id) => [id, byId.get(id) ?? nowhere]));
}

interface RawStore {
  locationId?: string;
  name?: string;
  address?: { addressLine1?: string; city?: string; state?: string; zipCode?: string };
}

/** Stores of every Kroger-owned chain near a ZIP code, nearest first. */
export async function findStores(env: Env, zip: string): Promise<KrogerStore[]> {
  const found = await getList<RawStore>(
    env, "locations", { "filter.zipCode.near": zip, "filter.radiusInMiles": "25", "filter.limit": "15" }, "store search",
  );
  return found.flatMap(({ locationId: id, name, address: a }) =>
    id && name
      ? [{ id, name, address: [a?.addressLine1, a?.city, [a?.state, a?.zipCode].filter(Boolean).join(" ")].filter(Boolean).join(", ") }]
      : [],
  );
}

/** Fuzzy name search, of one store if given. A person must confirm the choice. */
export async function searchByName(env: Env, term: string, locationId?: string): Promise<KrogerProduct[]> {
  // Kroger rejects long search terms; eight words is the limit reported by other projects.
  const words = term.replace(/[^\p{L}\p{N}\s'&.-]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.join("").length < 3) return [];
  return searchProducts(env, {
    "filter.term": words.join(" "), "filter.limit": "12", ...(locationId && { "filter.locationId": locationId }),
  });
}

// ---- Shopper sign-in and cart: one Kroger account per household ----

const redirectUri = (env: Env) => new URL("/kroger/callback", env.SITE_URL).href;

export function authorizeUrl(env: Env, state: string): string {
  return `${API}/connect/oauth2/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: env.KROGER_CLIENT_ID ?? "",
    redirect_uri: redirectUri(env),
    scope: "cart.basic:write",
    state,
  })}`;
}

export async function finishSignIn(env: Env, household: string, userId: string, code: string): Promise<void> {
  const t = await requestToken(env, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(env),
  });
  if (!t.refresh_token) throw new Error("Kroger returned no refresh token");
  const now = Date.now();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO kroger_auth
       (household_id, access_token, refresh_token, expires_at, needs_reconnect, connected_at, added_by)
     VALUES (?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(
      household,
      await encrypt(env, household, t.access_token),
      await encrypt(env, household, t.refresh_token),
      now + t.expires_in * 1000,
      now,
      userId,
    )
    .run();
}

/** The tokens in here are still encrypted. */
interface AuthRow {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  needs_reconnect: number;
}

const readAuth = (env: Env, household: string) =>
  env.DB.prepare("SELECT * FROM kroger_auth WHERE household_id = ?").bind(household).first<AuthRow>();

/** Returns a working token, or null if the shopper has to sign in again. */
async function getCartToken(env: Env, household: string, rejected?: string): Promise<string | null> {
  const auth = await readAuth(env, household);
  if (!auth || auth.needs_reconnect) return null;
  const current = await decrypt(env, household, auth.access_token);
  if (current !== rejected && auth.expires_at > Date.now() + 60_000) return current;

  const oldRefresh = await decrypt(env, household, auth.refresh_token);
  try {
    const t = await requestToken(env, { grant_type: "refresh_token", refresh_token: oldRefresh });
    // Kroger may hand out a new refresh token each time, so always keep the latest.
    await env.DB.prepare(
      `UPDATE kroger_auth SET access_token = ?, refresh_token = ?, expires_at = ?
       WHERE household_id = ? AND refresh_token = ?`,
    )
      .bind(
        await encrypt(env, household, t.access_token),
        await encrypt(env, household, t.refresh_token ?? oldRefresh),
        Date.now() + t.expires_in * 1000,
        household,
        auth.refresh_token,
      )
      .run();
    return t.access_token;
  } catch (e) {
    if (!(e instanceof TokenRefused)) throw e;
    // Another request may have refreshed at the same moment and used up the old token.
    const latest = await readAuth(env, household);
    if (latest && latest.refresh_token !== auth.refresh_token) {
      return decrypt(env, household, latest.access_token);
    }
    await env.DB.prepare(
      "UPDATE kroger_auth SET needs_reconnect = 1 WHERE household_id = ? AND refresh_token = ?",
    )
      .bind(household, auth.refresh_token)
      .run();
    return null;
  }
}

export async function krogerStatus(env: Env, household: string) {
  if (!krogerConfigured(env)) return "not_set_up" as const;
  const auth = await readAuth(env, household);
  if (!auth) return "disconnected" as const;
  return auth.needs_reconnect ? ("reconnect" as const) : ("connected" as const);
}

export const disconnect = (env: Env, household: string) =>
  env.DB.prepare("DELETE FROM kroger_auth WHERE household_id = ?").bind(household).run();

export type CartResult =
  | { status: "added" }
  | { status: "failed"; detail: string }
  /** No clear answer, so the item may be in the cart. Never retry this automatically. */
  | { status: "check_cart"; detail: string };

export async function addToCart(
  env: Env,
  household: string,
  productId: string,
  quantity: number,
  how: "pickup" | "delivery",
): Promise<CartResult> {
  if (!krogerConfigured(env)) return { status: "failed", detail: "Kroger is not set up yet" };

  let rejected: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    let token: string | null;
    try {
      token = await getCartToken(env, household, rejected);
    } catch (e) {
      // Nothing was sent to the cart yet, so this is a definite failure.
      if (!(e instanceof KrogerUnavailable)) console.error("Kroger token problem", e);
      return { status: "failed", detail: e instanceof KrogerUnavailable ? e.message : "Kroger sign-in failed" };
    }
    if (!token) return { status: "failed", detail: "Connect Kroger on the Settings page" };

    let res: Response;
    try {
      res = await callKroger(env, `${API}/cart/add`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ items: [{ upc: productId, quantity, modality: how.toUpperCase() }] }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return { status: "check_cart", detail: "Kroger did not answer" };
    }
    if (res.ok) return { status: "added" };
    if (res.status === 401 && attempt === 0) {
      rejected = token;
      continue;
    }
    if (res.status >= 500) return { status: "check_cart", detail: `Kroger had a problem (error ${res.status})` };
    return { status: "failed", detail: `Kroger didn't accept it (error ${res.status})` };
  }
  return { status: "failed", detail: "Kroger refused the sign-in" };
}

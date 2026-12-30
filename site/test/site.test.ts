import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as rawEnv } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { encrypt, sha256 } from "../src/crypto";
import type { Env } from "../src/env";
import worker from "../src/index";
import { mayUse } from "../src/login";
import { runScheduled } from "../src/scans";
import { largerPicture } from "../src/ui";

const env = rawEnv as unknown as Env;
const ORIGIN = "http://localhost:8787";
const MILK = "011110417008";
const MILK_GTIN = "0011110417008";
const MILK_KROGER = "0001111041700";
const BEANS = "9506000134352";
const STORE = { id: "01400376", name: "Kroger Landen", address: "2900 W. St. Rt. 22, Maineville, OH 45039" };

// ---- A pretend Kroger, Google, Open Food Facts and UPCitemdb ----

let knows: Set<string>;
let cartReply: () => Response;
let cartAdds: { upc: string; quantity: number; token: string; modality: string }[];
/** What the store has. Undefined means Kroger says nothing about stock, and null that the store doesn't sell it. */
let milkAtStore: object | null | undefined;
let productCalls: number;
/** The name searches Kroger finds something for. Null means all of them. */
let findable: string[] | null;
let searched: string[];
let milkPicture: string | undefined;
let foodFacts: object | null;
let upcItems: object[];
let kroger: "up" | "down";
let refresh: () => Response;
let idToken: string;
let googleKey: CryptoKey;
let googleJwk: object;

const json = (body: unknown, status = 200) => Response.json(body, { status });

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  googleKey = pair.privateKey;
  googleJwk = { ...(await exportJWK(pair.publicKey)), kid: "k", alg: "RS256", use: "sig" };
});

beforeEach(() => {
  knows = new Set([MILK_KROGER]);
  cartAdds = [];
  productCalls = 0;
  findable = null;
  searched = [];
  milkPicture = undefined;
  foodFacts = { product_name: "Fancy Beans" };
  upcItems = [];
  milkAtStore = undefined;
  cartReply = () => new Response(null, { status: 204 });
  kroger = "up";
  refresh = () => json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 1800 });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "api.kroger.com") {
      if (url.pathname.endsWith("/token")) {
        const grant = new URLSearchParams(String(init?.body)).get("grant_type");
        return grant === "client_credentials" ? json({ access_token: "app", expires_in: 1800 }) : refresh();
      }
      if (url.pathname.endsWith("/products")) {
        productCalls++;
        if (kroger === "down") return new Response("", { status: 503 });
        const id = url.searchParams.get("filter.productId");
        const term = url.searchParams.get("filter.term");
        if (term !== null) searched.push(term);
        if (term !== null && findable && !findable.includes(term)) return json({ data: [] });
        const atStore = url.searchParams.has("filter.locationId");
        if (atStore && milkAtStore === null) return json({ data: [] });
        const item = { size: "1 gal", ...(atStore && milkAtStore) };
        const product = { productId: MILK_KROGER, upc: MILK_KROGER, description: "Milk", items: [item],
          images: milkPicture ? [{ perspective: "front", sizes: [{ size: "medium", url: milkPicture }] }] : [] };
        return json({ data: !id || id.split(",").some((i) => knows.has(i)) ? [product] : [] });
      }
      if (url.pathname.endsWith("/locations")) {
        expect(url.searchParams.get("filter.zipCode.near")).toBe("45039");
        const address = { addressLine1: "2900 W. St. Rt. 22", city: "Maineville", state: "OH", zipCode: "45039" };
        return json({ data: [{ locationId: STORE.id, name: STORE.name, address }] });
      }
      if (url.pathname.endsWith("/cart/add")) {
        const res = cartReply();
        const token = new Headers(init?.headers).get("Authorization")!.slice(7);
        const { items } = JSON.parse(String(init?.body)) as { items: { upc: string; quantity: number; modality: string }[] };
        if (res.ok) cartAdds.push(...items.map((i) => ({ ...i, token })));
        return res;
      }
    }
    if (url.host === "oauth2.googleapis.com") return json({ id_token: idToken });
    if (url.host === "www.googleapis.com") return json({ keys: [googleJwk] });
    if (url.host === "world.openfoodfacts.org") return foodFacts ? json({ product: foodFacts }) : new Response("", { status: 404 });
    if (url.host === "api.upcitemdb.com") return json({ items: upcItems });
    if (url.host === "shop.example") {
      return url.pathname === "/works.jpg" ? new Response("x", { headers: { "Content-Type": "image/jpeg" } }) : new Response("", { status: 404 });
    }
    throw new Error(`unexpected request to ${url}`);
  });
});
afterEach(() => vi.unstubAllGlobals());

// ---- Helpers ----

// A new internet address for each test, so that they don't share a rate limit.
let address = 0;
beforeEach(() => void address++);

async function call(path: string, init: RequestInit = {}, e: Env = env): Promise<Response> {
  const ctx = createExecutionContext();
  const headers = new Headers(init.headers);
  headers.set("CF-Connecting-IP", `192.0.2.${address}`);
  const res = await worker.fetch(
    new Request(ORIGIN + path, { redirect: "manual", ...init, headers }) as Parameters<typeof worker.fetch>[0], e, ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const cookiesFrom = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

/** A signed-in person with their own household. */
class Person {
  constructor(readonly cookie: string, readonly household: string) {}
  get = (path: string) => call(path, { headers: { Cookie: this.cookie } });
  page = async (path: string) => {
    const res = await this.get(path);
    expect(res.status, path).toBe(200);
    return res.text();
  };
  post = (path: string, form: Record<string, string> = {}) =>
    call(path, { method: "POST", headers: { Origin: ORIGIN, Cookie: this.cookie }, body: new URLSearchParams(form) });

  async connectKroger(expiresAt = Date.now() + 1_800_000, token = `cart-of-${this.household}`) {
    await env.DB.prepare("INSERT OR REPLACE INTO kroger_auth VALUES (?, ?, ?, ?, 0, 0, NULL)")
      .bind(this.household, await encrypt(env, this.household, token), await encrypt(env, this.household, "refresh"), expiresAt)
      .run();
  }
  pairingCode = async () => (await (await this.post("/scanners/new")).text()).match(/class="code">([^<]+)</)![1]!;
}

const devSignIn = (email: string, cookie = "") =>
  call("/auth/dev", { method: "POST", headers: { Origin: ORIGIN, Cookie: cookie }, body: new URLSearchParams({ email }) });

async function person(email: string): Promise<Person> {
  const cookie = cookiesFrom(await devSignIn(email));
  const household = await env.DB.prepare("SELECT household_id FROM users WHERE email = ?").bind(email).first<string>("household_id");
  return new Person(cookie, household!);
}

const pairWith = (code: string) => call("/api/device/pair", { method: "POST", body: JSON.stringify({ code }) });

let nextId = 0;
const newScanId = () => (++nextId).toString(16).padStart(32, "0");

class Board {
  constructor(readonly token: string) {}
  static async pairedTo(p: Person) {
    return new Board((await (await pairWith(await p.pairingCode())).json<{ token: string }>()).token);
  }
  headers = () => ({ Authorization: `Bearer ${this.token}` });
  async scan(code: string | null, extra: Record<string, unknown> = {}) {
    const id = (extra.scan_id as string) ?? newScanId();
    const res = await call("/api/device/scans", {
      method: "POST", headers: this.headers(), body: JSON.stringify({ scan_id: id, code, age_ms: 0, ...extra }),
    });
    return { id, status: res.status, body: await res.json<Record<string, unknown>>() };
  }
  photo = (scanId: string, body: Uint8Array) =>
    call(`/api/device/scans/${scanId}/photo`, {
      method: "PUT", headers: { ...this.headers(), "Content-Length": String(body.length) }, body,
    });
  checkIn = () => call("/api/device/check-in", { method: "POST", headers: this.headers(), body: '{"firmware":"0.2.0"}' });
}

/** Presses the Undo button in the message that a form's answer carries to the next page. */
async function undo(p: Person, res: Response) {
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("flash="))!.split(";")[0]!.slice(6);
  const { undo } = JSON.parse(decodeURIComponent(cookie)) as { undo: { action: string; fields: Record<string, string> } };
  return p.post(undo.action, undo.fields);
}

function addPicture(p: Person, gtin: string, bytes = JPEG, extra: Record<string, string> = {}) {
  const body = new FormData();
  body.set("photo", new File([bytes], "photo.jpg", { type: "image/jpeg" }));
  for (const [k, v] of Object.entries(extra)) body.set(k, v);
  return call(`/items/${gtin}/photo`, { method: "POST", headers: { Origin: ORIGIN, Cookie: p.cookie }, body });
}

const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
const statusOf = (id: string) => env.DB.prepare("SELECT status FROM scans WHERE id = ?").bind(id).first("status");
const count = (table: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n");

let ann: Person;
let board: Board;
beforeEach(async () => {
  ann = await person("ann@example.com");
  await ann.connectKroger();
  board = await Board.pairedTo(ann);
});

describe("scans", () => {
  test("an exact Kroger match goes straight into the cart", async () => {
    const { body } = await board.scan(MILK);
    expect(body).toMatchObject({ result: "added", name: "Milk", want_photo: false });
    expect(cartAdds).toMatchObject([{ upc: MILK_KROGER, quantity: 1, modality: "PICKUP" }]);
  });

  test("resending a scan never adds twice", async () => {
    const { id } = await board.scan(MILK);
    expect((await board.scan(MILK, { scan_id: id })).body.result).toBe("added");
    expect(cartAdds).toHaveLength(1);
  });

  test("the same barcode is ignored within the cooldown, including as a QR code", async () => {
    await board.scan(MILK, { age_ms: 5000 });
    expect((await board.scan(`https://example.com/01/0${MILK_GTIN}`)).body.result).toBe("repeat");
    expect(cartAdds).toHaveLength(1);
  });

  test("the same barcode counts again after the cooldown", async () => {
    await board.scan(MILK, { age_ms: 11_000 });
    expect((await board.scan(MILK)).body.result).toBe("added");
    expect(cartAdds).toHaveLength(2);
  });

  test("an unknown barcode waits, then picking a product adds every waiting scan and is remembered", async () => {
    knows.clear();
    const first = await board.scan(BEANS, { age_ms: 60_000 });
    // Another database knows its name, so no photo is needed.
    expect(first.body).toMatchObject({ result: "needs_you", want_photo: false });
    await board.scan(BEANS, { age_ms: 30_000 });
    expect(cartAdds).toHaveLength(0);

    const html = await ann.page(`/scans/${first.id}`);
    expect(html).toContain("Fancy Beans");
    expect(html).toContain("Picking a product adds 2");

    await ann.post(`/scans/${first.id}/pick`, { id: "0001111099999", name: "Beans" });
    expect(cartAdds).toMatchObject([{ upc: "0001111099999", quantity: 2 }]);
    // A second tap does nothing.
    await ann.post(`/scans/${first.id}/pick`, { id: "0001111099999", name: "Beans" });
    expect(cartAdds).toHaveLength(1);

    expect((await board.scan(BEANS)).body.result).toBe("added");
    expect(cartAdds).toHaveLength(2);
  });

  test("a photo with no barcode waits, and is dropped if the barcode is read after all", async () => {
    const photo = await board.scan(null);
    expect(photo.body.result).toBe("needs_you");
    expect((await board.photo(photo.id, new Uint8Array([1, 2, 3]))).status).toBe(400);
    expect((await board.photo(photo.id, JPEG)).status).toBe(204);
    expect(new Uint8Array(await (await ann.get(`/scans/${photo.id}/photo`)).arrayBuffer())).toEqual(JPEG);

    expect((await board.scan(MILK, { replaces: photo.id })).body.result).toBe("added");
    expect(await statusOf(photo.id)).toBe("dismissed");
    expect((await ann.get(`/scans/${photo.id}/photo`)).status).toBe(404);
  });

  test("no clear answer from the cart is never retried automatically", async () => {
    cartReply = () => new Response("", { status: 502 });
    const { id, body } = await board.scan(MILK);
    expect(body.result).toBe("needs_you");
    expect(await statusOf(id)).toBe("check_cart");
    cartReply = () => new Response(null, { status: 204 });
    await runScheduled(env);
    expect(cartAdds).toHaveLength(0);
    await ann.post(`/scans/${id}/in-cart`);
    expect(await statusOf(id)).toBe("added");
  });

  test("a scan cut off part way is flagged for a person", async () => {
    const id = "f".repeat(32);
    await env.DB.prepare(
      `INSERT INTO scans (household_id, id, gtin, scanned_at, received_at, status, updated_at)
       VALUES (?, ?, ?, 0, 0, 'processing', 0)`,
    ).bind(ann.household, id, MILK_GTIN).run();
    expect((await board.scan(MILK, { scan_id: id })).status).toBe(503);
    await runScheduled(env);
    expect(await statusOf(id)).toBe("check_cart");
  });

  test("when Kroger search is down the site retries by itself", async () => {
    kroger = "down";
    const { id, body } = await board.scan(MILK);
    expect(body.result).toBe("queued");
    kroger = "up";
    await runScheduled(env);
    expect(await statusOf(id)).toBe("added");
    expect(cartAdds).toHaveLength(1);
  });

  test("items bought elsewhere go on the list instead", async () => {
    knows.clear();
    const { id } = await board.scan(BEANS, { age_ms: 60_000 });
    await ann.post(`/scans/${id}/details`, { product: "Market beans", then: "list" });
    expect((await board.scan(BEANS)).body.result).toBe("added");
    expect(cartAdds).toHaveLength(0);
    const list = await ann.page("/list");
    expect(list.match(/Market beans/g)).toHaveLength(1);
    expect(list).toContain("× 2");

    // One tap ticks off both, and Undo brings both back.
    const done = await ann.post(`/list/${id}/bought`);
    expect(await ann.page("/list")).not.toContain("Market beans");
    await undo(ann, done);
    expect(await ann.page("/list")).toContain("× 2");
  });
});

describe("pictures and details", () => {
  const KROGER_PICTURE = "https://www.kroger.com/product/images/medium/front/0001111041700";
  const OWN = `/items/${BEANS}/photo?v=`;
  const catalogPicture = () => env.DB.prepare("SELECT image_url FROM catalog WHERE gtin = ?").bind(BEANS).first("image_url");

  test("Kroger's picture and size are shown wherever the item is, and can't be replaced", async () => {
    milkPicture = KROGER_PICTURE;
    await board.scan(MILK);
    await addPicture(ann, MILK_GTIN);
    for (const path of ["/", "/list", "/items", `/items/${MILK_GTIN}`]) {
      const html = await ann.page(path);
      expect(html, path).toContain(`src="${KROGER_PICTURE}"`);
      expect(html, path).toContain("1 gal");
      expect(html, path).not.toContain("/photo?v=");
    }
    expect(await ann.page(`/items/${MILK_GTIN}`)).not.toContain("Use your own picture");
  });

  test("a product picked by hand is shown with its own picture", async () => {
    await board.scan(BEANS);
    milkPicture = KROGER_PICTURE;
    await ann.page(`/items/${BEANS}?q=milk`);
    await ann.post(`/items/${BEANS}/product`, { id: MILK_KROGER, name: "Milk", size: "1 gal" });
    expect(await ann.page(`/items/${BEANS}`)).toContain(`src="${KROGER_PICTURE}"`);
  });

  test("products picked before pictures were kept get theirs from the 5-minute job, asked for once", async () => {
    await board.scan(BEANS);
    await ann.post(`/items/${BEANS}/product`, { id: MILK_KROGER, name: "Milk" });
    milkPicture = KROGER_PICTURE;
    await runScheduled(env);
    expect(await ann.page("/items")).toContain(KROGER_PICTURE);
    const calls = productCalls;
    await runScheduled(env);
    expect(productCalls).toBe(calls);
  });

  test("when Kroger misses, the first database picture that still works is used", async () => {
    foodFacts = null;
    upcItems = [{ title: "Bean dip", size: "9 oz", images: ["http://shop.example/gone.jpg", "http://shop.example/works.jpg"] }];
    const { id } = await board.scan(BEANS);
    expect(await catalogPicture()).toBe("https://shop.example/works.jpg");
    const html = await ann.page(`/scans/${id}`);
    expect(html).toContain('src="https://shop.example/works.jpg"');
    expect(html).toContain("9 oz");
    expect(html).toContain("Picture from UPCitemdb");
  });

  test("if one database has the name but no picture, the other is asked, and not asked forever", async () => {
    upcItems = [{ title: "Beans", images: ["https://shop.example/gone.jpg"] }];
    await board.scan(BEANS);
    expect(await catalogPicture()).toBeNull();
    upcItems = [{ title: "Beans", images: ["https://shop.example/works.jpg"] }];
    await runScheduled(env);
    expect(await catalogPicture()).toBeNull();
    await env.DB.prepare("UPDATE catalog SET pictures_checked_at = NULL").run();
    await runScheduled(env);
    expect(await catalogPicture()).toBe("https://shop.example/works.jpg");
  });

  test("with no picture anywhere a person can add one, replace a database's, and remove it", async () => {
    const { id } = await board.scan(BEANS);
    expect(await ann.page(`/scans/${id}`)).toContain("Add your own picture");
    const res = await addPicture(ann, BEANS, JPEG, { scan: id });
    expect(res.headers.get("Location")).toBe(`/scans/${id}`);
    const html = await ann.page(`/scans/${id}`);
    const src = html.match(/src="(\/items\/[^"]+)"/)![1]!;
    expect(src).toContain(OWN);
    expect(new Uint8Array(await (await ann.get(src)).arrayBuffer())).toEqual(JPEG);

    await env.DB.prepare("UPDATE catalog SET image_url = 'https://shop.example/works.jpg' WHERE gtin = ?").bind(BEANS).run();
    expect(await ann.page(`/items/${BEANS}`)).toContain(`src="${OWN}`);
    await ann.post(`/items/${BEANS}/photo/remove`);
    expect(await ann.page(`/items/${BEANS}`)).toContain('src="https://shop.example/works.jpg"');
  });

  test("a file that isn't a small JPEG is refused", async () => {
    await board.scan(BEANS);
    await addPicture(ann, BEANS, new Uint8Array([1, 2, 3]));
    await addPicture(ann, BEANS, Uint8Array.from({ length: 1_100_000 }, (_, i) => JPEG[i] ?? 0));
    expect(await count("item_photos")).toBe(0);
  });

  test("the scanner's photo becomes the item's picture if there is no other", async () => {
    foodFacts = null;
    const { id } = await board.scan(BEANS);
    await board.photo(id, JPEG);
    await ann.post(`/scans/${id}/details`, { product: "Market beans", variety: "Smoky", then: "list" });
    expect(await count("scan_photos")).toBe(0);
    for (const path of ["/", "/list", "/items"]) expect(await ann.page(path), path).toContain(`src="${OWN}`);
  });

  test("flavor, size and pack can be filled in, and an unchanged form saves nothing", async () => {
    foodFacts = { product_name: "Fancy Beans", brands: "Fancy", quantity: "15 oz" };
    await board.scan(BEANS);
    const details = () => env.DB.prepare("SELECT details FROM items WHERE gtin = ?").bind(BEANS).first<string>("details");
    const form = { name: "Fancy Beans", buy_mode: "list", variety: "", size: "15 oz", pack_count: "" };
    await ann.post(`/items/${BEANS}`, form);
    expect(await details()).toBeNull();
    await ann.post(`/items/${BEANS}`, { ...form, variety: "Low Sodium", pack_count: "4" });
    expect(JSON.parse((await details())!)).toMatchObject({ brand: "Fancy", product: "Fancy Beans", variety: "Low Sodium", size: "15 oz", pack_count: "4" });
    await board.scan(BEANS, { age_ms: 0 });
    expect(await ann.page("/items")).toContain("Low Sodium · 15 oz · pack of 4");
  });
});

describe("Undo", () => {
  test("a dismissed scan comes back with its photo, which is otherwise deleted after an hour", async () => {
    const { id } = await board.scan(null);
    await board.photo(id, JPEG);
    const done = await ann.post(`/scans/${id}/dismiss`);
    expect(await statusOf(id)).toBe("dismissed");
    await runScheduled(env);
    await undo(ann, done);
    expect(await statusOf(id)).toBe("needs_you");
    expect((await ann.get(`/scans/${id}/photo`)).status).toBe(200);

    await ann.post(`/scans/${id}/dismiss`);
    await env.DB.batch([
      env.DB.prepare("UPDATE scans SET updated_at = 1 WHERE id = ?").bind(id),
      env.DB.prepare("UPDATE scan_photos SET created_at = ? WHERE scan_id = ?").bind(Date.now() - 2 * 3_600_000, id),
    ]);
    await runScheduled(env);
    expect((await ann.get(`/scans/${id}/photo`)).status).toBe(404);
    await ann.post(`/scans/${id}/undismiss`, { was: "needs_you" });
    expect(await statusOf(id)).toBe("dismissed");
  });

  test("it can't turn a dismissed scan into one that was added", async () => {
    const { id } = await board.scan(null);
    await ann.post(`/scans/${id}/dismiss`);
    await ann.post(`/scans/${id}/undismiss`, { was: "added" });
    expect(await statusOf(id)).toBe("dismissed");
  });

  test("an order marked by mistake can be taken back", async () => {
    await board.scan(MILK);
    const done = await ann.post("/list/bought");
    expect(await ann.page("/list")).not.toContain("Milk");
    await undo(ann, done);
    expect(await ann.page("/list")).toContain("Milk");
  });
});

test("larger copies are only asked for where they are known to exist", () => {
  expect(largerPicture("https://www.kroger.com/product/images/medium/front/0001111041700"))
    .toBe("https://www.kroger.com/product/images/xlarge/front/0001111041700");
  expect(largerPicture("https://images.openfoodfacts.org/images/products/000/111/front_en.4.200.jpg"))
    .toBe("https://images.openfoodfacts.org/images/products/000/111/front_en.4.full.jpg");
  expect(largerPicture("/scans/abc/photo")).toBeUndefined();
  expect(largerPicture("https://shop.example/medium/a.jpg")).toBeUndefined();
});

describe("similar items", () => {
  const NAME = { brand: "Acme", product: "Oat Milk", variety: "Vanilla", size: "64 fl oz" };

  test("when Kroger has no match, similar items are offered and nothing is added until one is picked", async () => {
    findable = ["Oat Milk"];
    const { id } = await board.scan(null);
    const res = await ann.post(`/scans/${id}/details`, { ...NAME, then: "kroger" });
    const html = await ann.page(res.headers.get("Location")!.split("#")[0]!);
    expect(searched).toEqual(["Acme Oat Milk Vanilla", "Acme Oat Milk", "Oat Milk Vanilla", "Oat Milk"]);
    expect(html).toContain("These are similar, not the same.");
    expect(html).toContain("Similar item");
    expect(cartAdds).toHaveLength(0);
    await ann.post(`/scans/${id}/pick`, { id: MILK_KROGER, name: "Milk" });
    expect(cartAdds).toMatchObject([{ upc: MILK_KROGER, quantity: 1 }]);
  });

  test("a match is never called similar, and costs one search", async () => {
    await board.scan(MILK);
    expect(await ann.page(`/items/${MILK_GTIN}?q=Acme+Oat+Milk`)).not.toContain("Similar item");
    expect(searched).toEqual(["Acme Oat Milk"]);
  });

  test("Kroger being down is an error, not a missing match", async () => {
    await board.scan(MILK);
    kroger = "down";
    const html = await ann.page(`/items/${MILK_GTIN}?q=Acme+Oat+Milk`);
    expect(html).toContain("Kroger product search error 503");
    expect(html).not.toMatch(/No match for|nothing similar/);
  });

  test("when nothing is similar either, it says so after a few tries", async () => {
    await board.scan(MILK);
    findable = [];
    expect(await ann.page(`/items/${MILK_GTIN}?q=One+Two+Three+Four+Five+Six`)).toContain("nothing similar");
    expect(searched.length).toBeLessThanOrEqual(5);
  });
});

test("identifying one unknown item goes on to the next, then home", async () => {
  const first = await board.scan(null);
  const second = await board.scan(null, { age_ms: 5000 });
  const res = await ann.post(`/scans/${first.id}/details`, { product: "Sponges", then: "list" });
  expect(res.headers.get("Location")).toBe(`/scans/${second.id}`);
  expect((await ann.post(`/scans/${second.id}/dismiss`, { flow: "next" })).headers.get("Location")).toBe("/");
});

test("the first page says what to do next", async () => {
  expect(await (await person("new@example.com")).page("/")).toContain("get you set up");
  expect(await ann.page("/")).toContain("Scan something");
  const before = await (await ann.get("/live")).text();
  await board.scan(MILK);
  expect(await ann.page("/")).toContain("All caught up");
  expect(await (await ann.get("/live")).text()).not.toBe(before);
  await board.scan(null);
  expect(await ann.page("/")).toContain("1 scan needs you");
});

describe("Kroger connection", () => {
  test("tokens are encrypted, and an expired sign-in is refreshed", async () => {
    await ann.connectKroger(0);
    expect((await board.scan(MILK)).body.result).toBe("added");
    expect(cartAdds[0]!.token).toBe("new-access");
    const row = await env.DB.prepare("SELECT * FROM kroger_auth").first();
    expect(JSON.stringify(row)).not.toMatch(/new-access|new-refresh/);
    // The saved token still works for the next scan.
    await board.scan(MILK, { age_ms: 20_000 });
    expect(cartAdds[1]!.token).toBe("new-access");
  });

  test("a refused refresh asks for reconnecting and adds nothing", async () => {
    await ann.connectKroger(0);
    refresh = () => new Response("", { status: 400 });
    expect((await board.scan(MILK)).body.result).toBe("failed");
    expect(await ann.page("/settings")).toContain("Kroger signed you out");
  });

  test("connecting checks the state value", async () => {
    const start = await ann.post("/kroger/connect");
    const to = new URL(start.headers.get("Location")!);
    expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/kroger/callback`);
    const Cookie = `${ann.cookie}; ${cookiesFrom(start)}`;
    const back = async (s: string) =>
      (await call(`/kroger/callback?code=abc&state=${s}`, { headers: { Cookie } })).headers.get("Location");
    expect(await back("wrong")).toContain("connect-failed");
    expect(await back(to.searchParams.get("state")!)).toBe("/settings?notice=connected");
  });

  test("the first setup goes on to its next step after connecting", async () => {
    const eve = await person("eve@example.com");
    const start = await eve.post("/kroger/connect");
    const state = new URL(start.headers.get("Location")!).searchParams.get("state");
    const back = await call(`/kroger/callback?code=abc&state=${state}`, { headers: { Cookie: `${eve.cookie}; ${cookiesFrom(start)}` } });
    expect(back.headers.get("Location")).toBe("/?notice=connected");
    const next = await eve.page("/?notice=connected");
    expect(next).toContain("Kroger is connected.");
    expect(next).toContain("Choose your store");
  });
});

describe("getting around", () => {
  test("a missing page is a normal page, and a missing picture is not", async () => {
    const get = (path: string, Accept: string) => call(path, { headers: { Cookie: ann.cookie, Accept } });
    const lost = await get("/items/123", "text/html");
    expect(lost.status).toBe(404);
    expect(await lost.text()).toContain("Go to your scans");
    expect(await (await get("/items/123/photo", "image/*")).text()).toBe("404 Not Found");
  });

  test("the list stays where it was used", async () => {
    const added = await ann.post("/list", { name: "Candles" });
    expect(added.headers.get("Location")).toBe("/list?added#elsewhere");
    const id = (await ann.page("/list")).match(/\/list\/(\w+)\/bought/)![1]!;
    const done = await ann.post(`/list/${id}/bought`);
    expect(done.headers.get("Location")).toBe("/list#elsewhere");
    expect((await undo(ann, done)).headers.get("Location")).toBe("/list#elsewhere");
  });

  test("it says how many unknown items are left", async () => {
    knows.clear();
    foodFacts = null;
    const { id } = await board.scan(BEANS);
    expect(await ann.page(`/scans/${id}`)).not.toContain("more after this");
    await board.scan(null);
    expect(await ann.page(`/scans/${id}`)).toContain("1 more after this");
  });
});

describe("stock at the household's store", () => {
  const has = (stockLevel?: string, curbside = true, delivery = true, instore = true) => ({
    ...(stockLevel && { inventory: { stockLevel } }), fulfillment: { curbside, delivery, instore },
  });
  const forget = () => env.DB.prepare("DELETE FROM stock").run();

  test("a store is found by ZIP code, and chosen", async () => {
    expect(await ann.page("/list")).not.toContain("Choose your store");
    await board.scan(MILK);
    expect(await ann.page("/list")).toContain("Choose your store");
    expect(await ann.page("/store?zip=45039")).toContain(STORE.address);
    expect(await ann.page("/store?zip=4503")).toContain("Enter a 5-digit ZIP code");
    await ann.post("/store", { ...STORE, id: "nonsense!" });
    expect(await ann.page("/settings")).not.toContain(STORE.name);
    await ann.post("/store", STORE);
    expect(await ann.page("/settings")).toContain(STORE.name);
  });

  test("items go into the cart for pickup unless delivery is chosen, and a new store keeps that choice", async () => {
    await board.scan(MILK, { age_ms: 60_000 });
    await ann.post("/store", STORE);
    await ann.post("/store/fulfillment", { how: "delivery" });
    await ann.post("/store", { ...STORE, id: "01400999" });
    await board.scan(MILK);
    expect(cartAdds.map((a) => a.modality)).toEqual(["PICKUP", "DELIVERY"]);
  });

  test("each answer from Kroger is shown in words, for the way this household orders", async () => {
    await ann.post("/store", STORE);
    await board.scan(MILK);
    for (const [answer, label] of [
      [has("HIGH"), "In stock"],
      [has("LOW"), "Low stock"],
      [has("TEMPORARILY_OUT_OF_STOCK"), "Out of stock"],
      [has("HIGH", false), "Not available for pickup, only delivery"],
      [has("HIGH", false, false), "Not available for pickup, only in the store"],
      [has(), "Stock unknown"],
      [undefined, "Stock unknown"],
      [null, "Not sold at your store"],
    ] as const) {
      milkAtStore = answer;
      await forget();
      for (const path of ["/list", `/items/${MILK_GTIN}`]) expect(await ann.page(path), label).toContain(label);
    }
  });

  test("an item that can't be ordered is still added, and the first page says so without asking Kroger", async () => {
    milkAtStore = has("TEMPORARILY_OUT_OF_STOCK");
    await ann.post("/store", STORE);
    const before = await (await ann.get("/live")).text();
    expect((await board.scan(MILK)).body.result).toBe("added");
    const calls = productCalls;
    expect(await ann.page("/")).toContain("Out of stock");
    expect(await (await ann.get("/live")).text()).not.toBe(before);
    expect(await ann.page("/list")).toContain("1 item may be missing from your pickup order");
    expect(productCalls).toBe(calls);
  });

  test("Kroger is asked again after half an hour, and old answers are cleared out", async () => {
    milkAtStore = has("HIGH");
    await ann.post("/store", STORE);
    await board.scan(MILK);
    await env.DB.prepare("UPDATE stock SET checked_at = ?").bind(Date.now() - 31 * 60_000).run();
    milkAtStore = has("LOW");
    expect(await ann.page("/")).not.toContain("In stock");
    expect(await ann.page("/list")).toContain("Low stock");
    await env.DB.prepare("UPDATE stock SET checked_at = 1").run();
    await runScheduled(env);
    expect(await count("stock")).toBe(0);
  });

  test("when Kroger is down the list still opens", async () => {
    await ann.post("/store", STORE);
    await board.scan(MILK);
    await forget();
    kroger = "down";
    const list = await ann.page("/list");
    expect(list).toContain("Milk");
    expect(list).toContain("Couldn&#39;t check stock");
  });

  test("search results show stock", async () => {
    milkAtStore = has("LOW");
    await ann.post("/store", STORE);
    await board.scan(MILK);
    expect(await ann.page(`/items/${MILK_GTIN}?q=oat`)).toMatch(/Low stock[\s\S]*Low stock[\s\S]*Stock is for pickup at Kroger Landen/);
  });
});

describe("one household can't reach another's data", () => {
  let bob: Person;
  let bobBoard: Board;
  let unknown: string;
  beforeEach(async () => {
    await ann.post("/store", STORE);
    bob = await person("bob@example.com");
    await bob.connectKroger();
    bobBoard = await Board.pairedTo(bob);
    knows.delete(MILK_KROGER);
    unknown = (await board.scan(BEANS)).id;
    await board.photo(unknown, JPEG);
    await addPicture(ann, BEANS);
    knows.add(MILK_KROGER);
    await board.scan(MILK);
    cartAdds = [];
  });

  const everythingOfAnns = () =>
    env.DB.batch(
      ["scans", "scan_photos", "photo_readings", "items", "item_photos", "store_products", "scanners", "kroger_auth", "kroger_store"].map((t) =>
        env.DB.prepare(`SELECT * FROM ${t} WHERE household_id = ?`).bind(ann.household),
      ),
    ).then((r) => JSON.stringify(r.map((x) => x.results)));

  test("pages show nothing of someone else's", async () => {
    for (const path of ["/", "/list", "/items", "/settings"]) {
      const html = await bob.page(path);
      expect(html, path).not.toMatch(/Milk|Beans|ann@example\.com/);
    }
    const annScanner = await env.DB.prepare("SELECT id FROM scanners WHERE household_id = ?").bind(ann.household).first("id");
    for (const path of [`/scans/${unknown}`, `/scans/${unknown}/photo`, `/items/${MILK_GTIN}`, `/items/${BEANS}/photo`, `/scanners/${annScanner}`]) {
      expect((await bob.get(path)).status, path).toBe(404);
    }
  });

  test("no button works on someone else's things", async () => {
    const before = await everythingOfAnns();
    const scanner = await env.DB.prepare("SELECT id FROM scanners WHERE household_id = ?").bind(ann.household).first("id");
    const annId = await env.DB.prepare("SELECT id FROM users WHERE household_id = ?").bind(ann.household).first("id");
    const product = { id: "0001111099999", name: "Mine now", product: "Mine now", then: "list" };
    for (const [path, form] of [
      ...["pick", "retry", "in-cart", "dismiss", "undismiss", "details", "read"].map((a) => [`/scans/${unknown}/${a}`, product] as const),
      ["/list/bought", {}],
      [`/list/${unknown}/bought`, {}],
      [`/items/${MILK_GTIN}`, { name: "Hacked", buy_mode: "list" }],
      [`/items/${MILK_GTIN}/product`, product],
      [`/items/${BEANS}/photo/remove`, {}],
      [`/scanners/${scanner}`, { name: "Hacked" }],
      [`/scanners/${scanner}/remove`, {}],
      [`/household/${annId}/remove`, {}],
      ["/kroger/disconnect", {}],
      ["/store", STORE],
      ["/store/fulfillment", { how: "delivery" }],
    ] as const) {
      await bob.post(path, form as Record<string, string>);
      expect(await everythingOfAnns(), path).toBe(before);
    }
    expect((await addPicture(bob, BEANS)).status).toBe(404);
    expect(await everythingOfAnns()).toBe(before);
    expect(cartAdds).toHaveLength(0);
  });

  test("a scanner fills only its own household's cart, even with a copied scan ID", async () => {
    const { body } = await bobBoard.scan(MILK, { scan_id: unknown, replaces: unknown });
    expect(body.result).toBe("added");
    expect(cartAdds.map((a) => a.token)).toEqual([`cart-of-${bob.household}`]);
    expect((await bobBoard.photo(unknown, JPEG)).status).toBe(204);
    expect(await env.DB.prepare("SELECT status FROM scans WHERE household_id = ? AND id = ?")
      .bind(ann.household, unknown).first("status")).toBe("needs_you");
  });

  test("picks stay private, while barcode lookups are shared", async () => {
    await ann.post(`/items/${MILK_GTIN}/product`, { id: "0001111099999", name: "Oat milk" });
    await ann.post(`/items/${MILK_GTIN}`, { name: "Ann's milk", buy_mode: "kroger" });
    const calls = productCalls;
    expect((await bobBoard.scan(MILK)).body).toMatchObject({ result: "added", name: "Milk" });
    expect(cartAdds).toMatchObject([{ upc: MILK_KROGER }]);
    expect(productCalls).toBe(calls);
  });
});

describe("scanners", () => {
  test("a pairing code works once, in any case, and only until it expires", async () => {
    const code = await ann.pairingCode();
    expect(code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect((await pairWith("AAAA-AAAA")).status).toBe(400);
    expect((await pairWith(` ${code.toLowerCase().replace("-", "")} `)).status).toBe(200);
    expect((await pairWith(code)).status).toBe(400);
    const late = await ann.pairingCode();
    await env.DB.prepare("UPDATE pairing_codes SET expires_at = 1").run();
    expect((await pairWith(late)).status).toBe(400);
  });

  test("guessing pairing codes is cut off", async () => {
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await pairWith("AAAA-AAAA")).status;
    expect(last).toBe(429);
  });

  test("a household can have only so many", async () => {
    const early = await ann.pairingCode();
    await env.DB.batch(Array.from({ length: 9 }, (_, i) =>
      env.DB.prepare("INSERT INTO scanners (id, household_id, name, token_hash, created_at) VALUES (?1, ?2, ?1, ?1, 0)").bind(`s${i}`, ann.household)));
    expect((await pairWith(early)).status).toBe(400);
    expect((await ann.post("/scanners/new")).status).toBe(303);
    expect(await count("scanners")).toBe(10);
  });

  test("a removed or unknown scanner is refused", async () => {
    expect((await board.checkIn()).status).toBe(200);
    const id = await env.DB.prepare("SELECT id FROM scanners").first("id");
    await ann.post(`/scanners/${id}/remove`);
    expect((await board.checkIn()).status).toBe(401);
    expect((await board.scan(MILK)).status).toBe(401);
    expect((await call("/api/device/check-in", { method: "POST" })).status).toBe(401);
    expect((await new Board("0".repeat(64)).checkIn()).status).toBe(401);
  });

  test("each scanner has its own settings, sent at its next check-in", async () => {
    const second = await Board.pairedTo(ann);
    const id = await env.DB.prepare("SELECT id FROM scanners WHERE token_hash = ?").bind(await sha256(board.token)).first("id");
    await ann.post(`/scanners/${id}`, { name: "Garage", cooldown_s: "15", present_mm: "9999", photo_start: "shake", photo_after_ms: "2500", turn_ms: "3000" });
    expect(await (await board.checkIn()).json()).toEqual({ cooldown_s: 15, present_mm: 400, photo_start: "shake", photo_after_ms: 2500, turn_ms: 3000, sound: false });
    expect(await (await second.checkIn()).json()).toMatchObject({ cooldown_s: 10, photo_start: "auto", sound: true });
    expect(await ann.page("/settings")).toContain("Garage");
  });

  test("one that sends a scan is online, and an open page hears about it", async () => {
    await board.scan(MILK); // before the first scan, the page shows setup steps instead
    await env.DB.prepare("UPDATE scanners SET last_seen = ?").bind(Date.now() - 3_600_000).run();
    expect(await ann.page("/")).toContain("Scanner offline");
    const live = async () => (await ann.get("/live")).json<{ online: number }>();
    expect((await live()).online).toBe(0);
    await board.scan(MILK);
    expect((await live()).online).toBe(1);
    expect(await ann.page("/")).toContain("Scanner online");
  });
});

describe("accounts", () => {
  /** Runs Google's round trip. `claims` changes what the pretend Google says. */
  async function google(claims: Record<string, unknown> = {}, audience = "google-client", site = env) {
    const start = await call("/auth/google", { method: "POST", headers: { Origin: new URL(site.SITE_URL).origin } }, site);
    const to = new URL(start.headers.get("Location")!);
    idToken = await new SignJWT({
      email: "cat@example.com", email_verified: true, name: "Cat", nonce: to.searchParams.get("nonce")!, ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "k" })
      .setIssuer("https://accounts.google.com").setAudience(audience).setSubject("google-123")
      .setIssuedAt().setExpirationTime("1h").sign(googleKey);
    return call(`/auth/google/callback?code=x&state=${to.searchParams.get("state")}`, {
      headers: { Cookie: cookiesFrom(start) },
    }, site);
  }

  test("anyone with a Google account can sign up, and comes back to the same account", async () => {
    const res = await google();
    expect(res.headers.get("Location")).toBe("/");
    expect((await call("/", { headers: { Cookie: cookiesFrom(res) } })).status).toBe(200);
    const users = await count("users");
    await google({ email: "new-address@example.com" });
    expect(await count("users")).toBe(users);
  });

  test("a Google reply that isn't for us is refused", async () => {
    const users = await count("users");
    for (const res of [
      await google({ nonce: "other" }),
      await google({ email_verified: false }),
      await google({}, "another-app"),
      await call("/auth/google/callback?code=x&state=guess"),
    ]) {
      expect(res.headers.get("Location")).toBe("/login?failed=1");
    }
    expect(await count("users")).toBe(users);
  });

  test("pages need a session, and posts must come from this site", async () => {
    for (const path of ["/", "/list", "/items", "/settings", "/scans/x/photo", "/kroger/callback"]) {
      expect((await call(path)).headers.get("Location"), path).toBe("/login");
    }
    const evil = await call("/list", {
      method: "POST", headers: { Cookie: ann.cookie, Origin: "https://evil.example" }, body: new URLSearchParams({ name: "x" }),
    });
    expect(evil.status).toBe(403);
    await ann.post("/auth/logout");
    expect((await ann.get("/")).headers.get("Location")).toBe("/login");
  });

  test("browsers are told to say where a form came from", async () => {
    // With "no-referrer" they send "Origin: null", and every button on the site is refused.
    expect((await ann.get("/")).headers.get("Referrer-Policy")).toBe("same-origin");
  });

  test("an expired session no longer works", async () => {
    await env.DB.prepare("UPDATE sessions SET expires_at = 1").run();
    expect((await ann.get("/")).headers.get("Location")).toBe("/login");
  });

  test("test sign-in is off on a real address", async () => {
    const live = { ...env, SITE_URL: "https://grocery-scanner.app" };
    const res = await call("/auth/dev", {
      method: "POST", headers: { Origin: live.SITE_URL }, body: new URLSearchParams({ email: "ann@example.com" }),
    }, live);
    expect(res.status).toBe(404);
  });

  test("a private site lets in only the people on its list, and nobody if the list is missing", () => {
    const site = { ...env, SITE_URL: "https://test.example", PRIVATE_SITE: "true" };
    expect(mayUse(site, "ann@example.com")).toBe(false);
    expect(mayUse({ ...site, ALLOWED_EMAILS: "" }, "")).toBe(false);
    const listed = { ...site, ALLOWED_EMAILS: "Ann@example.com, bob@example.com" };
    expect(mayUse(listed, "ann@example.com")).toBe(true);
    expect(mayUse(listed, "eve@example.com")).toBe(false);
    expect(mayUse(listed, "n@example.com")).toBe(false);
    const live = { ...env, SITE_URL: "https://grocery-scanner.app" };
    expect(mayUse(live, "eve@example.com")).toBe(true);
    // The list alone is enough.
    expect(mayUse({ ...live, ALLOWED_EMAILS: "ann@example.com" }, "ann@example.com")).toBe(true);
    expect(mayUse({ ...live, ALLOWED_EMAILS: "ann@example.com" }, "eve@example.com")).toBe(false);
    expect(mayUse({ ...live, ALLOWED_EMAILS: "" }, "eve@example.com")).toBe(false);
  });

  test("a private site refuses a stranger's Google account, and ends the session of someone taken off the list", async () => {
    const site = { ...env, SITE_URL: "https://test.example", PRIVATE_SITE: "true", ALLOWED_EMAILS: "cat@example.com" };
    const users = await count("users");
    expect((await google({ email: "eve@example.com" }, undefined, site)).headers.get("Location")).toBe("/login?refused=1");
    expect(await count("users")).toBe(users);
    const res = await google({}, undefined, site);
    expect(res.headers.get("Location")).toBe("/");
    const Cookie = cookiesFrom(res);
    expect((await call("/", { headers: { Cookie } }, site)).status).toBe(200);
    expect((await call("/", { headers: { Cookie } }, { ...site, ALLOWED_EMAILS: "" })).headers.get("Location")).toBe("/login");
  });

  test("an invite lets one person share the household, and removing them ends it", async () => {
    await board.scan(MILK);
    const link = (await (await ann.post("/household/invite")).text()).match(/\/join\/[0-9a-f]{64}/)![0];
    // Dan has no account yet: the invite is remembered through sign-up.
    const sent = await call(link);
    expect(sent.headers.get("Location")).toBe("/login");
    const signedUp = await devSignIn("dan@example.com", cookiesFrom(sent));
    expect(signedUp.headers.get("Location")).toBe(link);
    const dan = new Person(cookiesFrom(signedUp).match(/session=[0-9a-f]+/)![0], ann.household);
    expect(await dan.page("/")).not.toContain("Milk");
    await dan.post(link);
    expect(await dan.page("/")).toContain("Milk");
    expect(await count("households")).toBe(1);

    const eve = await person("eve@example.com");
    await eve.post(link);
    expect(await eve.page("/")).not.toContain("Milk");

    const danId = await env.DB.prepare("SELECT id FROM users WHERE email = 'dan@example.com'").first("id");
    await ann.post(`/household/${danId}/remove`);
    expect(await dan.page("/")).not.toContain("Milk");
  });

  test("a Kroger login and AI key leave with the person who added them, and nobody else's do", async () => {
    const link = (await (await ann.post("/household/invite")).text()).match(/\/join\/[0-9a-f]{64}/)![0];
    const dan = await person("dan@example.com");
    await dan.post(link);
    const start = await dan.post("/kroger/connect");
    const state = new URL(start.headers.get("Location")!).searchParams.get("state");
    await call(`/kroger/callback?code=abc&state=${state}`, { headers: { Cookie: `${dan.cookie}; ${cookiesFrom(start)}` } });
    const id = (email: string) => env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<string>("id");
    const [annId, danId] = [await id("ann@example.com"), await id("dan@example.com")];
    expect(await env.DB.prepare("SELECT added_by FROM kroger_auth").first("added_by")).toBe(danId);
    await env.DB.prepare("INSERT INTO ai_keys (household_id, company, key, ending, added_at, added_by) VALUES (?, 'Claude', 'x', 'x', 0, ?)")
      .bind(ann.household, annId).run();

    await ann.post(`/household/${danId}/remove`);
    expect(await count("kroger_auth")).toBe(0);
    expect(await count("ai_keys")).toBe(1);
    expect((await board.scan(MILK)).body.result).toBe("failed");
    expect(cartAdds).toHaveLength(0);
  });

  test("links made before someone deletes their account stop working", async () => {
    const invite = async (p: Person) => (await (await p.post("/household/invite")).text()).match(/\/join\/[0-9a-f]{64}/)![0];
    const dan = await person("dan@example.com");
    await dan.post(await invite(ann));
    const link = await invite(dan);
    await dan.post("/account/delete");
    expect(await count("invites")).toBe(0);
    const eve = await person("eve@example.com");
    expect(await eve.page(link)).toContain("expired or was already used");
  });

  test("joining can't silently abandon a household that has data", async () => {
    const bob = await person("bob@example.com");
    await Board.pairedTo(bob);
    const link = (await (await ann.post("/household/invite")).text()).match(/\/join\/[0-9a-f]{64}/)![0];
    await bob.post(link);
    expect(await bob.page("/settings")).not.toContain("ann@example.com");
  });

  test("deleting the last account deletes everything it had", async () => {
    const { id } = await board.scan(null);
    await board.photo(id, JPEG);
    await board.scan(MILK);
    await addPicture(ann, MILK_GTIN);
    await ann.post("/store", STORE);
    await ann.post("/account/delete");
    for (const t of ["item_photos", "users", "households", "sessions", "scans", "scan_photos", "items", "scanners", "kroger_auth", "kroger_store"]) {
      expect(await count(t), t).toBe(0);
    }
  });
});

describe("limits on what one household can use", () => {
  test("pictures share a fixed amount of space, which others don't use up", async () => {
    const full = async (household: string) => {
      const big = Array.from({ length: 50 }, (_, i) => String(i).padStart(13, "9"));
      await env.DB.batch(big.flatMap((g) => [
        env.DB.prepare("INSERT INTO items (household_id, gtin, created_at, updated_at) VALUES (?, ?, 0, 0)").bind(household, g),
        env.DB.prepare("INSERT INTO item_photos VALUES (?, ?, zeroblob(1000000), 0)").bind(household, g),
      ]));
    };
    const bob = await person("bob@example.com");
    await full(bob.household);
    const { id } = await board.scan(null);
    expect((await board.photo(id, JPEG)).status).toBe(204);
    await env.DB.prepare("DELETE FROM items WHERE household_id = ?").bind(bob.household).run();

    await full(ann.household);
    const next = await board.scan(null);
    expect((await board.photo(next.id, JPEG)).status).toBe(413);
    await board.scan(MILK);
    await addPicture(ann, MILK_GTIN);
    expect(await env.DB.prepare("SELECT 1 FROM item_photos WHERE gtin = ?").bind(MILK_GTIN).first()).toBeNull();
  });

  test("oversized requests are refused, whoever sends them", async () => {
    const body = "x".repeat(10_000_001);
    expect((await call("/api/device/pair", { method: "POST", body })).status).toBe(413);
    expect((await call("/auth/dev", { method: "POST", headers: { Origin: ORIGIN }, body })).status).toBe(413);
  });

  test("typed barcodes can be looked up only so often", async () => {
    const { id } = await board.scan(null);
    const code = (i: number) => {
      const digits = String(30000000000 + i);
      const sum = [...digits].reduce((n, d, at) => n + Number(d) * (at % 2 ? 1 : 3), 0);
      return digits + ((10 - (sum % 10)) % 10);
    };
    for (let i = 0; i < 25; i++) await ann.post(`/scans/${id}/barcode`, { code: code(i) });
    const looked = await env.DB.prepare("SELECT COUNT(*) AS n FROM catalog WHERE gtin LIKE '0300000%'").first<number>("n");
    expect(looked).toBeGreaterThan(0);
    expect(looked).toBeLessThanOrEqual(20);
  });
});

test("every page renders", async () => {
  await board.scan(MILK);
  const scanner = await env.DB.prepare("SELECT id FROM scanners").first("id");
  const paths = [`/scanners/${scanner}`, "/", "/list", "/items", `/items/${MILK_GTIN}`, `/items/${MILK_GTIN}?q=milk`, "/settings", "/store", "/account/delete"];
  for (const path of [...paths, "/login"]) expect((await ann.get(path)).status, path).toBe(200);
});

test("the live site has no simulate page", async () => {
  expect((await ann.get("/simulate")).status).toBe(404);
  expect((await ann.post("/simulate/scan", { code: MILK })).status).toBe(404);
  expect(await ann.page("/")).not.toMatch(/simulate|Test site/i);
});

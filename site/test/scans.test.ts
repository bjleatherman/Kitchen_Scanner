import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as rawEnv } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import worker from "../src/index";
import { runScheduled } from "../src/scans";

const env = rawEnv as unknown as Env;
const ORIGIN = "http://localhost:8787";
const MILK = "011110417008";
const MILK_GTIN = "0011110417008";
const MILK_KROGER = "0001111041700";

// A pretend Kroger, Open Food Facts and UPCitemdb.
let knows: Set<string>;
let cartReply: () => Response;
let cartAdds: { upc: string; quantity: number }[];
let kroger: "up" | "down";
let refresh: () => Response;

const json = (body: unknown, status = 200) => Response.json(body, { status });

beforeEach(async () => {
  knows = new Set([MILK_KROGER]);
  cartAdds = [];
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
        if (kroger === "down") return new Response("", { status: 503 });
        const id = url.searchParams.get("filter.productId");
        const product = { productId: MILK_KROGER, upc: MILK_KROGER, description: "Milk", items: [{ size: "1 gal" }] };
        return json({ data: !id || knows.has(id) ? [product] : [] });
      }
      if (url.pathname.endsWith("/cart/add")) {
        const res = cartReply();
        if (res.ok) cartAdds.push(...(JSON.parse(String(init?.body)) as { items: typeof cartAdds }).items);
        return res;
      }
    }
    if (url.host === "world.openfoodfacts.org") return json({ product: { product_name: "Fancy Beans" } });
    throw new Error(`unexpected request to ${url}`);
  });
  await connectKroger();
});
afterEach(() => vi.unstubAllGlobals());

const connectKroger = (expiresAt = Date.now() + 1_800_000) =>
  env.DB.prepare("INSERT OR REPLACE INTO kroger_auth VALUES (1, 'access', 'refresh', ?, 0, 0)").bind(expiresAt).run();

async function call(path: string, init: RequestInit = {}, e: Env = env): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(ORIGIN + path, init) as Parameters<typeof worker.fetch>[0], e, ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

let nextId = 0;
const newId = () => (++nextId).toString(16).padStart(32, "0");
const device = { Authorization: "Bearer test-device-token" };

async function scan(code: string | null, extra: Record<string, unknown> = {}) {
  const id = (extra.scan_id as string) ?? newId();
  const res = await call("/api/device/scans", {
    method: "POST",
    headers: device,
    body: JSON.stringify({ scan_id: id, code, age_ms: 0, ...extra }),
  });
  return { id, status: res.status, body: await res.json<Record<string, unknown>>() };
}

const post = (path: string, form: Record<string, string> = {}, origin = ORIGIN) =>
  call(path, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(form), redirect: "manual" });

const statusOf = (id: string) => env.DB.prepare("SELECT status FROM scans WHERE id = ?").bind(id).first("status");

test("an exact Kroger match goes straight into the cart", async () => {
  const { body } = await scan(MILK);
  expect(body).toMatchObject({ result: "added", name: "Milk", want_photo: false });
  expect(cartAdds).toEqual([{ upc: MILK_KROGER, quantity: 1, modality: "PICKUP" }]);
});

test("resending a scan never adds twice", async () => {
  const { id } = await scan(MILK);
  const again = await scan(MILK, { scan_id: id });
  expect(again.body.result).toBe("added");
  expect(cartAdds).toHaveLength(1);
});

test("the same barcode is ignored within the cooldown, including as a QR code", async () => {
  await scan(MILK, { age_ms: 5000 });
  expect((await scan(`https://example.com/01/0${MILK_GTIN}`)).body.result).toBe("repeat");
  expect(cartAdds).toHaveLength(1);
});

test("the same barcode counts again after the cooldown", async () => {
  await scan(MILK, { age_ms: 11_000 });
  expect((await scan(MILK)).body.result).toBe("added");
  expect(cartAdds).toHaveLength(2);
});

test("an unknown barcode waits, then picking a product adds every waiting scan and is remembered", async () => {
  knows.clear();
  const beans = "9506000134352";
  const first = await scan(beans, { age_ms: 60_000 });
  expect(first.body).toMatchObject({ result: "needs_you", want_photo: true });
  await scan(beans, { age_ms: 30_000 });
  expect(cartAdds).toHaveLength(0);

  const html = await (await call(`/scans/${first.id}`)).text();
  expect(html).toContain("Fancy Beans");
  expect(html).toContain("Picking a product adds 2");

  await post(`/scans/${first.id}/pick`, { id: "0001111099999", name: "Beans" });
  expect(cartAdds).toMatchObject([{ upc: "0001111099999", quantity: 2 }]);
  // A second tap does nothing.
  await post(`/scans/${first.id}/pick`, { id: "0001111099999", name: "Beans" });
  expect(cartAdds).toHaveLength(1);

  expect((await scan(beans)).body.result).toBe("added");
  expect(cartAdds).toHaveLength(2);
});

test("a photo with no barcode waits, and is dropped if the barcode is read after all", async () => {
  const photo = await scan(null);
  expect(photo.body.result).toBe("needs_you");
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
  const put = (body: Uint8Array) =>
    call(`/api/device/scans/${photo.id}/photo`, {
      method: "PUT", headers: { ...device, "Content-Length": String(body.length) }, body,
    });
  expect((await put(new Uint8Array([1, 2, 3]))).status).toBe(400);
  expect((await put(jpeg)).status).toBe(204);
  const served = await call(`/scans/${photo.id}/photo`);
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(jpeg);

  expect((await scan(MILK, { replaces: photo.id })).body.result).toBe("added");
  expect(await statusOf(photo.id)).toBe("dismissed");
  expect((await call(`/scans/${photo.id}/photo`)).status).toBe(404);
});

test("no clear answer from the cart is never retried automatically", async () => {
  cartReply = () => new Response("", { status: 502 });
  const { id, body } = await scan(MILK);
  expect(body.result).toBe("needs_you");
  expect(await statusOf(id)).toBe("check_cart");
  cartReply = () => new Response(null, { status: 204 });
  await runScheduled(env);
  expect(cartAdds).toHaveLength(0);
  await post(`/scans/${id}/in-cart`);
  expect(await statusOf(id)).toBe("added");
});

test("a scan cut off part way is flagged for a person", async () => {
  await env.DB.prepare(
    "INSERT INTO scans (id, gtin, scanned_at, received_at, status, updated_at) VALUES (?, ?, 0, 0, 'processing', 0)",
  ).bind("f".repeat(32), MILK_GTIN).run();
  expect((await scan(MILK, { scan_id: "f".repeat(32) })).status).toBe(503);
  await runScheduled(env);
  expect(await statusOf("f".repeat(32))).toBe("check_cart");
});

test("when Kroger search is down the site retries by itself", async () => {
  kroger = "down";
  const { id, body } = await scan(MILK);
  expect(body.result).toBe("queued");
  kroger = "up";
  await runScheduled(env);
  expect(await statusOf(id)).toBe("added");
  expect(cartAdds).toHaveLength(1);
});

test("an expired Kroger sign-in is refreshed and the new refresh token kept", async () => {
  await connectKroger(0);
  expect((await scan(MILK)).body.result).toBe("added");
  expect(await env.DB.prepare("SELECT refresh_token FROM kroger_auth").first("refresh_token")).toBe("new-refresh");
});

test("a refused refresh asks for reconnecting and adds nothing", async () => {
  await connectKroger(0);
  refresh = () => new Response("", { status: 400 });
  expect((await scan(MILK)).body.result).toBe("failed");
  expect(await (await call("/settings")).text()).toContain("Kroger signed you out");
});

test("items bought elsewhere go on the list instead", async () => {
  knows.clear();
  const { id } = await scan("9506000134352", { age_ms: 60_000 });
  await post(`/scans/${id}/list`, { name: "Market beans" });
  expect((await scan("9506000134352")).body.result).toBe("added");
  expect(cartAdds).toHaveLength(0);
  expect((await (await call("/list")).text()).match(/Market beans/g)).toHaveLength(2);
});

test("pages need a login, and posts must come from this site", async () => {
  const deployed = { ...env, DEV_NO_LOGIN: undefined };
  expect((await call("/", {}, deployed)).status).toBe(503);
  const withAccess = { ...deployed, ACCESS_TEAM_DOMAIN: "x.cloudflareaccess.com", ACCESS_AUD: "aud" };
  expect((await call("/", {}, withAccess)).status).toBe(403);
  expect((await call("/", { headers: { "Cf-Access-Jwt-Assertion": "junk" } }, withAccess)).status).toBe(403);
  expect((await post("/list", { name: "x" }, "https://evil.example")).status).toBe(403);
});

test("the board needs its token", async () => {
  const init = { method: "POST", body: "{}" };
  expect((await call("/api/device/check-in", init)).status).toBe(401);
  expect((await call("/api/device/check-in", { ...init, headers: { Authorization: "Bearer no" } })).status).toBe(401);
  expect((await call("/api/device/check-in", { ...init, headers: device }, { ...env, DEVICE_TOKEN: "" })).status).toBe(401);
});

test("settings saved on the site reach the board at its next check-in", async () => {
  await post("/settings", { cooldown_s: "15", present_mm: "9999", photo_after_ms: "2500" });
  const res = await call("/api/device/check-in", { method: "POST", headers: device, body: '{"firmware":"0.1.0"}' });
  expect(await res.json()).toEqual({ cooldown_s: 15, present_mm: 400, photo_after_ms: 2500, sound: false });
});

test("connecting Kroger checks the state value", async () => {
  const start = await post("/kroger/connect");
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  const cookie = start.headers.get("Set-Cookie")!.split(";")[0]!;
  const back = (s: string) => call(`/kroger/callback?code=abc&state=${s}`, { headers: { Cookie: cookie }, redirect: "manual" });
  expect((await back("wrong")).headers.get("Location")).toContain("connect-failed");
  expect((await back(state)).headers.get("Location")).toContain("notice=connected");
});

test("every page renders", async () => {
  await scan(MILK);
  for (const path of ["/", "/list", "/items", `/items/${MILK_GTIN}`, `/items/${MILK_GTIN}?q=milk`, "/settings"]) {
    expect((await call(path)).status, path).toBe(200);
  }
});

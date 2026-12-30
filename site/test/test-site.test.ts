import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as rawEnv } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Env } from "../src/env";
import worker from "../src/test-site";

const ORIGIN = "http://localhost:8787";
const MILK = "011110417008";
const env = { ...(rawEnv as unknown as Env), PRIVATE_SITE: "true", KROGER_CLIENT_ID: "", KROGER_CLIENT_SECRET: "" };

// The name databases are the only outside services the test site may use on its own.
let outside: string[];
let cookies: Map<string, string>;
let household: string;
let address = 0;

async function call(path: string, form?: Record<string, string> | FormData, e: Env = env): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(ORIGIN + path, {
      redirect: "manual",
      method: form ? "POST" : "GET",
      headers: {
        Origin: ORIGIN,
        "CF-Connecting-IP": `198.51.100.${address}`,
        Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      },
      body: form && (form instanceof FormData ? form : new URLSearchParams(form)),
    }) as Parameters<typeof worker.fetch>[0],
    e,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  for (const c of res.headers.getSetCookie()) {
    const [, name, value] = c.match(/^([^=]+)=([^;]*)/)!;
    cookies.set(name!, value!);
  }
  return res;
}

/** Follows redirects like a browser, and returns the last page. */
async function go(path: string, form?: Record<string, string> | FormData, e: Env = env): Promise<string> {
  let res = await call(path, form, e);
  while (res.headers.has("Location")) res = await call(res.headers.get("Location")!, undefined, e);
  expect(res.status, path).toBe(200);
  return res.text();
}

const scan = (form: Record<string, string>) => go("/simulate/scan", form);
const cart = () =>
  env.DB.prepare("SELECT product_id, quantity FROM pretend_cart WHERE household_id = ?").bind(household).all().then((r) => r.results);
const MILK_ROW = (quantity: number) => [{ product_id: "0001111041700", quantity }];

beforeEach(async () => {
  address++;
  outside = [];
  cookies = new Map();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    outside.push(`${init?.method ?? "GET"} ${url.host}${url.pathname}`);
    if (url.host === "api.kroger.com") {
      return url.pathname.endsWith("/token")
        ? Response.json({ access_token: "real-app", expires_in: 1800 })
        : Response.json({ data: [{ upc: "0950600013435", description: "Real Beans" }] });
    }
    return Response.json({ product: { product_name: "Fancy Beans" } });
  });
  await call("/auth/dev", { email: "ann@example.com" });
  household = (await env.DB.prepare("SELECT household_id FROM users").first<string>("household_id"))!;
  await go("/simulate/pair", {});
  await go("/simulate/mode", { mode: "working" });
  const signIn = await go("/kroger/connect", {});
  expect(signIn).toContain("Pretend Kroger sign-in");
  const allow = signIn.match(/href="(\/kroger\/callback[^"]*code=[^"]*)"/)![1]!.replaceAll("&amp;", "&");
  expect(await go(allow)).toContain("Kroger is connected");
});
afterEach(() => vi.unstubAllGlobals());

test("a scan goes through the real device API into a pretend cart, and nothing reaches Kroger", async () => {
  const html = await scan({ code: MILK });
  expect(html).toContain("Green light");
  expect(html).toContain("Pretend Milk");
  expect(await cart()).toEqual(MILK_ROW(1));
  expect(await go("/list")).toContain("Pretend Milk");
  expect(await go("/settings")).toContain("Online");
  expect(outside).toEqual([]);
});

test("sending the same scan again adds nothing, and a quick second scan is a repeat", async () => {
  const html = await scan({ code: MILK, age: "300" });
  const id = html.match(/name="id" value="([0-9a-f]{32})"/)![1]!;
  expect(await go("/simulate/resend", { id })).toContain("Green light");
  expect(await cart()).toEqual(MILK_ROW(1));
  await scan({ code: MILK });
  expect(await scan({ code: MILK })).toContain("White flash");
  expect(await cart()).toEqual(MILK_ROW(2));
});

test("an unreadable item sends a photo, and is replaced when its barcode reads", async () => {
  const html = await scan({});
  expect(html).toContain("Amber light");
  expect(html).toContain("It also sent a photo");
  const id = html.match(/\/scans\/([0-9a-f]{32})"/)![1]!;
  expect((await call(`/scans/${id}/photo`)).headers.get("Content-Type")).toBe("image/jpeg");
  expect(await scan({ code: MILK, replaces: id })).toContain("Green light");
  expect(await env.DB.prepare("SELECT status FROM scans WHERE id = ?").bind(id).first("status")).toBe("dismissed");
});

test("your own photo is sent, and one that is too large is refused", async () => {
  const upload = (bytes: number) => {
    const form = new FormData();
    form.set("code", "");
    const jpeg = new Uint8Array(bytes);
    jpeg.set([0xff, 0xd8]);
    form.set("photo", new File([jpeg], "a.jpg", { type: "image/jpeg" }));
    return go("/simulate/scan", form);
  };
  expect(await upload(500)).toContain("It also sent a photo");
  expect(await env.DB.prepare("SELECT LENGTH(jpeg) AS n FROM scan_photos").first("n")).toBe(500);
  expect(await upload(1_000_001)).toContain("over 1 MB");
});

test("Kroger trouble can be switched on, and shows the matching light", async () => {
  await go("/simulate/mode", { mode: "search_down" });
  expect(await scan({ code: MILK })).toContain("Purple light");
  await go("/simulate/mode", { mode: "working" });
  await go("/simulate/job", {});
  expect(await cart()).toEqual(MILK_ROW(1));

  for (const [mode, light] of [["cart_unclear", "Amber light"], ["cart_refuses", "Red light"], ["signed_out", "Red light"]] as const) {
    await go("/simulate/start-over", {});
    await go("/simulate/mode", { mode });
    expect(await scan({ code: MILK }), mode).toContain(light);
  }
  expect(await go("/settings")).toContain("Kroger signed you out");
  expect(await cart()).toEqual([]);
});

test("an unknown item can be identified from pretend search results", async () => {
  const id = (await scan({ code: "9506000134352" })).match(/\/scans\/([0-9a-f]{32})"/)![1]!;
  expect(await go(`/scans/${id}`)).toContain("Pretend Black Beans");
  await go(`/scans/${id}/pick`, { id: "0001111099002", name: "Pretend Black Beans" });
  expect(await cart()).toEqual([{ product_id: "0001111099002", quantity: 1 }]);
  expect(outside.join()).not.toContain("kroger");
});

test("with its own Kroger ID, only product searches are real", async () => {
  const real = { ...env, KROGER_CLIENT_ID: "id", KROGER_CLIENT_SECRET: "secret" };
  expect(await go("/simulate/scan", { code: "9506000134352" }, real)).toContain("Real Beans");
  expect(await cart()).toEqual([{ product_id: "0950600013435", quantity: 1 }]);
  expect(outside).toEqual(["POST api.kroger.com/v1/connect/oauth2/token", "GET api.kroger.com/v1/products"]);
});

test("each pretend item shows a different stock answer, at a pretend store", async () => {
  const found = await go("/store?zip=45501");
  expect(found).toContain("Pretend Kroger Uptown");
  await go("/store", { id: "PRETEND1", name: "Pretend Kroger Uptown", address: "1 Example St" });
  for (const code of [MILK, "011110990013", "011110990020", "011110990037", "011110990044"]) await scan({ code });
  const labels = async () => [...(await go("/list")).matchAll(/<\/svg>([^<]+)<\/span><\/(?:span|a)><span class="count"/g)].map((m) => m[1]);
  // In order of name: beans, coffee, dish soap, milk, paper towels.
  expect(await labels()).toEqual(["Out of stock", "Not sold at your store", "In stock", "In stock", "Low stock"]);
  await go("/store/fulfillment", { how: "delivery" });
  expect((await labels())[2]).toBe("Not available for delivery, only pickup");
  expect(outside).toEqual([]);
});

test("with its own Kroger ID, real and pretend stock are combined", async () => {
  const real = { ...env, KROGER_CLIENT_ID: "id", KROGER_CLIENT_SECRET: "secret" };
  await go("/store", { id: "01400376", name: "Kroger Landen", address: "" }, real);
  await go("/simulate/scan", { code: MILK }, real);
  await go("/simulate/scan", { code: "9506000134352" }, real);
  await env.DB.prepare("DELETE FROM stock").run();
  const list = await go("/list", undefined, real);
  expect(list).toContain("In stock");
  expect(list).toContain("Stock unknown");
});

test("every page says it is the test site, and simulating needs a sign-in on this site", async () => {
  for (const path of ["/", "/simulate", "/login"]) expect(await go(path), path).toContain("Test site.");
  cookies.clear();
  expect((await call("/simulate")).headers.get("Location")).toBe("/login");
  expect((await call("/simulate/scan", { code: MILK })).headers.get("Location")).toBe("/login");
});

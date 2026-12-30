import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as rawEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { decrypt, encrypt } from "../src/crypto";
import type { Env } from "../src/env";
import worker from "../src/index";
import testSite from "../src/test-site";
import { cleanReading, fullName, searchWords } from "../src/photo-reader";
import { parseAnswer } from "../src/photo-reader/prompt";
import { runScheduled } from "../src/scans";

const ORIGIN = "http://localhost:8787";
const MILK_KROGER = "0001111041700";
const BEANS = "9506000134352";
const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
const READ = {
  brand: "Bush's Best", product: "Black Beans", variety: "Low Sodium", size: "15 oz (425 g)", pack_count: "",
  category: "canned beans", other: "organic", barcode: "", unsure: "",
};
const KEY = "sk-ant-api03-pretend-key-WXYZ";
const NOTHING = { ...cleanReading({}), unsure: "Too blurry" };

let asked: { model: string; input: any }[];
let gemma: () => unknown;
let claude: () => Response;
let claudeAsked: any[];
let cartAdds: string[];
let env: Env;
let cookie: string;
let token: string;
let address = 0;

const chat = (content: unknown) => ({
  choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 100 },
});
const claudeSays = (text: string, stop_reason = "end_turn") =>
  Response.json({
    id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason,
    content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text }],
    usage: { input_tokens: 2000, output_tokens: 200 },
  });

async function call(path: string, init: RequestInit = {}, site: { fetch: typeof worker.fetch } = worker) {
  const ctx = createExecutionContext();
  const headers = new Headers(init.headers);
  headers.set("CF-Connecting-IP", `203.0.113.${address}`);
  if (!path.startsWith("/api")) headers.set("Cookie", cookie), headers.set("Origin", ORIGIN);
  const res = await site.fetch(new Request(ORIGIN + path, { redirect: "manual", ...init, headers }) as Parameters<typeof worker.fetch>[0], env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const page = async (path: string) => {
  const res = await call(path);
  expect(res.status, path).toBe(200);
  return (await res.text()).replaceAll("&#39;", "'");
};
const post = (path: string, form: Record<string, string> = {}) => call(path, { method: "POST", body: new URLSearchParams(form) });
const addKey = (key = KEY) => post("/settings/photos/claude", { key });

let nextId = 0;
async function scan(code: string | null, extra: Record<string, unknown> = {}) {
  const id = (++nextId).toString(16).padStart(32, "e");
  const res = await call("/api/device/scans", {
    method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ scan_id: id, code, age_ms: 0, ...extra }),
  });
  return { id, ...(await res.json<{ result: string; want_photo: boolean }>()) };
}
const photo = (id: string) =>
  call(`/api/device/scans/${id}/photo`, {
    method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Length": String(JPEG.length) }, body: JPEG,
  });
const barcodePhoto = (id: string, jpeg = new Uint8Array([0xff, 0xd8, 9])) =>
  call(`/api/device/scans/${id}/barcode-photo`, {
    method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Length": String(jpeg.length) }, body: jpeg,
  });
const reading = (id: string) => env.DB.prepare("SELECT * FROM photo_readings WHERE scan_id = ?").bind(id).first<any>();

beforeEach(async () => {
  address++;
  asked = [];
  claudeAsked = [];
  cartAdds = [];
  gemma = () => chat(JSON.stringify(READ));
  claude = () => claudeSays(JSON.stringify({ ...READ, brand: "Claude's" }));
  const AI = { run: async (model: string, input: unknown) => (asked.push({ model, input }), gemma()) };
  env = { ...(rawEnv as unknown as Env), AI: AI as unknown as Ai, PHOTO_READERS: "gemma-4,claude-haiku" };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host === "api.anthropic.com") {
      const key = new Headers(init?.headers).get("Authorization");
      if (url.pathname === "/v1/models") {
        return key === `Bearer ${KEY}`
          ? Response.json({ data: [], has_more: false, first_id: null, last_id: null })
          : Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 });
      }
      claudeAsked.push({ body: JSON.parse(String(init?.body)), key });
      return claude();
    }
    if (url.pathname.endsWith("/token")) return Response.json({ access_token: "app", expires_in: 1800 });
    if (url.pathname.endsWith("/cart/add")) return cartAdds.push(JSON.parse(String(init?.body)).items[0].upc), new Response(null, { status: 204 });
    if (url.host === "api.kroger.com") {
      const milk = { productId: MILK_KROGER, upc: MILK_KROGER, description: "Milk", items: [{ size: "1 gal" }] };
      return Response.json({ data: url.searchParams.get("filter.productId") === MILK_KROGER ? [milk] : [] });
    }
    return new Response("", { status: 404 }); // the name databases don't know anything here
  });
  cookie = "";
  const signedIn = await call("/auth/dev", { method: "POST", body: new URLSearchParams({ email: "ann@example.com" }) });
  cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const code = (await (await post("/scanners/new")).text()).match(/class="code">([^<]+)</)![1]!;
  token = (await (await call("/api/device/pair", { method: "POST", body: JSON.stringify({ code }) })).json<{ token: string }>()).token;
});
afterEach(() => vi.unstubAllGlobals());

describe("an unknown item", () => {
  test("its photo is read, shown for correction, and what the person confirms is remembered", async () => {
    const first = await scan(BEANS, { age_ms: 60_000 });
    expect(first).toMatchObject({ result: "needs_you", want_photo: true });
    expect((await photo(first.id)).status).toBe(204);
    expect(await reading(first.id)).toMatchObject({ state: "done", reader: "gemma-4 v2", tries: 1 });
    expect(asked[0]!.input.messages[1].content[0].image_url.url).toBe("data:image/jpeg;base64,/9gBAgM=");
    expect(await page("/")).toContain("Looks like Bush's Best Black Beans, Low Sodium, 15 oz (425 g)");

    const html = await page(`/scans/${first.id}`);
    for (const value of ["Bush's Best", "Black Beans", "Low Sodium", "15 oz (425 g)", "organic"]) expect(html).toContain(`value="${value}"`);

    // Nothing happens until the person says so, and their correction wins.
    expect(await env.DB.prepare("SELECT status FROM scans WHERE id = ?").bind(first.id).first("status")).toBe("needs_you");
    await post(`/scans/${first.id}/details`, { ...READ, size: "28 oz", then: "list" });
    expect(await page("/list")).toContain("Bush's Best Black Beans, Low Sodium, 28 oz");
    expect(await reading(first.id)).toBeNull();
    expect(await scan(BEANS)).toMatchObject({ result: "added", want_photo: false });
  });

  test("a second scan asks for no second photo, and shows the first one", async () => {
    const first = await scan(BEANS, { age_ms: 60_000 });
    await photo(first.id);
    const second = await scan(BEANS);
    expect(second).toMatchObject({ result: "needs_you", want_photo: false });
    const html = await page(`/scans/${second.id}`);
    expect(html).toContain(`/scans/${first.id}/photo`);
    expect(html).toContain('value="Black Beans"');
  });

  test("choosing Kroger searches for the brand and product, without the size", async () => {
    const { id } = await scan(BEANS);
    await photo(id);
    const res = await post(`/scans/${id}/details`, { ...READ, then: "kroger" });
    expect(res.headers.get("Location")).toBe(`/scans/${id}?q=Bush%27s+Best+Black+Beans+Low+Sodium#find`);
    expect(await page(`/scans/${id}`)).toContain('value="Bush\'s Best Black Beans Low Sodium"');
  });

  test("with no barcode, the photo moves to the scan whose barcode is read later", async () => {
    const early = await scan(null);
    await photo(early.id);
    const late = await scan(BEANS, { replaces: early.id });
    expect(late.want_photo).toBe(false);
    expect((await call(`/scans/${late.id}/photo`)).status).toBe(200);
    expect(await reading(late.id)).toMatchObject({ state: "done" });
    expect(await reading(early.id)).toBeNull();
  });

  test("an empty form is refused", async () => {
    const { id } = await scan(null);
    await photo(id);
    await post(`/scans/${id}/details`, { brand: " ", product: "", then: "list" });
    expect(await env.DB.prepare("SELECT status FROM scans WHERE id = ?").bind(id).first("status")).toBe("needs_you");
  });
});

describe("a barcode the scanner couldn't read", () => {
  const status = (id: string) => env.DB.prepare("SELECT status, gtin FROM scans WHERE id = ?").bind(id).first();
  async function bothPhotos(barcode: string) {
    gemma = () => chat(JSON.stringify({ ...READ, barcode }));
    const { id } = await scan(null);
    expect((await barcodePhoto(id)).status).toBe(204);
    await photo(id);
    return id;
  }
  const connectKroger = () => env.DB.prepare(
    "INSERT INTO kroger_auth SELECT id, ?, ?, ?, 0, 0, NULL FROM households",
  ).bind("x", "x", 0).run();

  test("both photos go to the AI, front first, and both are shown with the number and its product", async () => {
    const id = await bothPhotos("0 11110 41700 8");
    const sent = asked[0]!.input.messages[1].content;
    expect(sent.map((p: any) => p.image_url?.url)).toEqual(["data:image/jpeg;base64,/9gBAgM=", "data:image/jpeg;base64,/9gJ", undefined]);
    const html = await page(`/scans/${id}`);
    expect(html).toContain(`/scans/${id}/photo`);
    expect(html).toContain(`/scans/${id}/barcode-photo`);
    expect(html).toContain("<strong>Milk, 1 gal</strong>");
    expect(html).toContain('value="011110417008"');
    expect((await call(`/scans/${id}/barcode-photo`)).headers.get("Content-Type")).toBe("image/jpeg");
    // The AI's number alone does nothing.
    expect(await status(id)).toEqual({ status: "needs_you", gtin: null });
    expect(cartAdds).toEqual([]);
  });

  test("once confirmed, it acts like a scan, and the photos go", async () => {
    const id = await bothPhotos("011110417008");
    await connectKroger();
    const { household_id: h } = (await env.DB.prepare("SELECT household_id FROM kroger_auth").first<any>())!;
    await env.DB.prepare("UPDATE kroger_auth SET access_token = ?, refresh_token = ?, expires_at = ?")
      .bind(await encrypt(env, h, "t"), await encrypt(env, h, "t"), Date.now() + 1e6).run();
    await post(`/scans/${id}/barcode`, { code: "011110417008", shown: "0011110417008" });
    expect(await status(id)).toEqual({ status: "added", gtin: "0011110417008" });
    expect(cartAdds).toEqual([MILK_KROGER]);
    await post(`/scans/${id}/barcode`, { code: "011110417008", shown: "0011110417008" });
    expect(cartAdds).toHaveLength(1);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM barcode_photos").first("n")).toBe(0);
  });

  test("a corrected number is looked up and shown before it is used", async () => {
    const id = await bothPhotos("01111041700?");
    expect(await page(`/scans/${id}`)).toContain("At least one digit is missing or wrong");
    const wrong = await post(`/scans/${id}/barcode`, { code: "011110417007", shown: "" });
    expect(wrong.headers.get("Location")).toBe(`/scans/${id}?code=011110417007#barcode`);
    const fixed = await post(`/scans/${id}/barcode`, { code: "0 11110 41700 8", shown: "" });
    expect(await status(id)).toEqual({ status: "needs_you", gtin: null });
    expect(await page(fixed.headers.get("Location")!.replace("#barcode", ""))).toContain("<strong>Milk, 1 gal</strong>");
  });

  test("a number nobody knows is kept, so that what the person says is remembered for it", async () => {
    const id = await bothPhotos(BEANS);
    await post(`/scans/${id}/barcode`, { code: BEANS, shown: BEANS });
    expect(await status(id)).toEqual({ status: "needs_you", gtin: BEANS });
    await post(`/scans/${id}/details`, { ...READ, then: "list" });
    await env.DB.prepare("UPDATE scans SET scanned_at = scanned_at - 60000").run(); // past the cooldown
    expect(await scan(BEANS)).toMatchObject({ result: "added" });
  });

  test("its photo is dropped when the barcode is read after all, and follows the rules for photos", async () => {
    const early = await bothPhotos("");
    expect((await barcodePhoto(early, new Uint8Array([1, 2, 3]))).status).toBe(400);
    await scan(BEANS, { replaces: early });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM barcode_photos").first("n")).toBe(0);
    expect((await barcodePhoto("f".repeat(32))).status).toBe(404);
    const old = await bothPhotos("");
    await env.DB.prepare("UPDATE barcode_photos SET created_at = 1").run();
    await runScheduled(env);
    expect((await call(`/scans/${old}/barcode-photo`)).status).toBe(404);
  });
});

describe("choosing models", () => {
  test("Claude is used only with a key, when Cloudflare fails or sees nothing", async () => {
    gemma = () => { throw new Error("you have used up your daily free allocation"); };
    const without = await scan(null);
    await photo(without.id);
    expect(claudeAsked).toHaveLength(0);
    expect(await reading(without.id)).toMatchObject({ state: "waiting" });
    const stuck = await page(`/scans/${without.id}`);
    expect(stuck).not.toContain("Reading the photo");
    expect(stuck).toContain("Gemma 4: Cloudflare's free AI allowance for today is used up");
    expect(stuck).toContain("Read the photo again");
    expect(await (await call("/live")).text()).toContain(`${without.id}stuck`);

    await addKey();
    const failed = await scan(null);
    await photo(failed.id);
    expect(claudeAsked[0]).toMatchObject({ key: `Bearer ${KEY}`, body: { model: "claude-haiku-5-5" } });
    expect(await reading(failed.id)).toMatchObject({ state: "done", reader: "claude-haiku v2" });

    gemma = () => chat(NOTHING); // already parsed, as some models return it
    const blank = await scan(null);
    await photo(blank.id);
    expect(await reading(blank.id)).toMatchObject({ reader: "claude-haiku v2" });
  });

  test("after three failed tries a person can still type it in, or ask again", async () => {
    gemma = () => chat("Sorry, I can't.");
    const { id } = await scan(null);
    await photo(id);
    for (let i = 0; i < 2; i++) {
      await env.DB.prepare("UPDATE photo_readings SET updated_at = updated_at - 600000").run();
      await runScheduled(env);
    }
    expect(await reading(id)).toMatchObject({ state: "failed", tries: 3 });
    expect(await page(`/scans/${id}`)).toContain("couldn't be read");
    gemma = () => chat(JSON.stringify(READ));
    await post(`/scans/${id}/read`);
    expect(await reading(id)).toMatchObject({ state: "done" });
  });

  test("a photo shows as being read until the try ends, or is cut off", async () => {
    const { id } = await scan(null);
    await photo(id);
    const set = (updated: number) =>
      env.DB.prepare("UPDATE photo_readings SET state = 'waiting', reading = NULL, updated_at = ?").bind(updated).run();
    await set(Date.now());
    expect(await page(`/scans/${id}`)).toContain(`data-reading="${id}"`);
    await set(Date.now() - 90_000);
    expect(await page(`/scans/${id}`)).toContain("Read the photo again");
  });

  test("a household can't use more than its share in a day", async () => {
    const { id } = await scan(null);
    await photo(id);
    await env.DB.prepare("UPDATE photo_counts SET photos = 60").run();
    const next = await scan(null);
    expect((await photo(next.id)).status).toBe(204);
    expect(asked).toHaveLength(1);
    expect(await page(`/scans/${next.id}`)).toContain("What is it?");
  });

  test("dealing with a scan doesn't give its reading back", async () => {
    const photos = () => env.DB.prepare("SELECT photos FROM photo_counts").first("photos");
    const { id } = await scan(null);
    await photo(id);
    await env.DB.prepare("UPDATE photo_counts SET photos = 59").run();
    const second = await scan(null);
    await photo(second.id);
    expect(asked).toHaveLength(2);
    await env.DB.prepare("DELETE FROM photo_readings").run();
    const third = await scan(null);
    await photo(third.id);
    expect(asked).toHaveLength(2);
    expect(await photos()).toBe(60);
    // A new day starts over.
    await env.DB.prepare("UPDATE photo_counts SET day = day - 1").run();
    await photo((await scan(null)).id);
    expect(asked).toHaveLength(3);
    expect(await photos()).toBe(1);
  });

  test("a try by the 5-minute job counts too, even past the limit", async () => {
    gemma = () => { throw new Error("down"); };
    await photo((await scan(null)).id);
    await env.DB.prepare("UPDATE photo_counts SET photos = 60").run();
    await env.DB.prepare("UPDATE photo_readings SET updated_at = updated_at - 600000").run();
    await runScheduled(env);
    expect(await env.DB.prepare("SELECT photos FROM photo_counts").first("photos")).toBe(61);
  });

  test("a Claude answer that was cut off is not used", async () => {
    await addKey();
    await post("/settings/photos", { first: "claude-haiku", backup: "" });
    claude = () => claudeSays(JSON.stringify(READ), "max_tokens");
    const { id } = await scan(null);
    await photo(id);
    expect(await reading(id)).toMatchObject({ state: "waiting", reading: null });
  });
});

describe("photo reading in Settings", () => {
  const savedKey = () => env.DB.prepare("SELECT * FROM ai_keys").first<any>();
  const readBy = async () => {
    const { id } = await scan(null);
    await photo(id);
    return (await reading(id))?.reader ?? null;
  };

  test("a key is checked, stored encrypted, and never shown", async () => {
    expect(await page("/settings/photos")).toMatch(/value="claude-opus"[^>]*disabled/);
    expect(await (await addKey("sk-ant-api03-wrong-key-0000")).text()).toContain("didn&#39;t accept this key");
    expect(await (await addKey("hello")).text()).toContain("doesn&#39;t look like");
    expect(await (await addKey("sk-ant-oat01-subscription-token")).text()).toContain("subscription");
    expect(await savedKey()).toBeNull();

    expect((await addKey(` ${KEY} `)).headers.get("Location")).toBe("/settings/photos");
    const row = await savedKey();
    expect(row).toMatchObject({ company: "Claude", ending: "WXYZ", problem: null });
    expect(JSON.stringify(row)).not.toContain("pretend");
    for (const path of ["/settings", "/settings/photos"]) expect(await page(path)).not.toContain("pretend-key");
    expect(await page("/settings/photos")).toContain("ends in WXYZ");
    expect(await page("/settings/photos")).not.toMatch(/value="claude-opus"[^>]*disabled/);
  });

  test("the test site never encrypts a real key with its public stand-in for TOKEN_KEY", async () => {
    env = { ...env, TOKEN_KEY: undefined, PRIVATE_SITE: "true" };
    const onTest = (init?: RequestInit) => call("/settings/photos" + (init ? "/claude" : ""), init, testSite as typeof worker);
    await onTest({ method: "POST", body: new URLSearchParams({ key: KEY }) });
    expect(await (await onTest()).text()).toContain("ends in WXYZ");
    const { key, household_id } = await savedKey();
    await expect(decrypt({ ...env, TOKEN_KEY: "0".repeat(64) }, household_id, key)).rejects.toThrow();
  });

  test("the chosen models are used in order, and Off reads nothing", async () => {
    await post("/settings/photos", { first: "claude-opus", backup: "gemma-4" }); // no key yet, so only the backup counts
    expect(await readBy()).toBe("gemma-4 v2");
    await addKey();
    await post("/settings/photos", { first: "claude-opus", backup: "gemma-4" });
    expect(await page("/settings")).toContain("Claude Opus 5.6, then Gemma 4");
    expect(await readBy()).toBe("claude-opus v2");
    await post("/settings/photos", { first: "off", backup: "gemma-4" });
    expect(await readBy()).toBeNull();
    expect(await page("/settings/photos")).toMatch(/value="off" checked/);
  });

  test("removing the key falls back to the site's own choice", async () => {
    await addKey();
    await post("/settings/photos", { first: "claude-opus", backup: "" });
    await post("/settings/photos/claude/remove");
    expect(await savedKey()).toBeNull();
    expect(await readBy()).toBe("gemma-4 v2");
  });

  test("running out of credits is shown until Claude answers again", async () => {
    await addKey();
    await post("/settings/photos", { first: "claude-haiku", backup: "gemma-4" });
    claude = () => Response.json(
      { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, { status: 400 });
    expect(await readBy()).toBe("gemma-4 v2");
    expect(await page("/settings")).toContain("out of credits");
    claude = () => claudeSays(JSON.stringify(READ));
    expect(await readBy()).toBe("claude-haiku v2");
    expect(await page("/settings")).not.toContain("out of credits");
  });

  test("another household can't use the key", async () => {
    await addKey();
    const signedIn = await call("/auth/dev", { method: "POST", body: new URLSearchParams({ email: "bob@example.com" }) });
    cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const html = await page("/settings/photos");
    expect(html).not.toContain("WXYZ");
    expect(html).toMatch(/value="claude-haiku"[^>]*disabled/);
    await post("/settings/photos/claude/remove");
    expect(await savedKey()).toMatchObject({ ending: "WXYZ" });
  });
});

test("one photo can be compared across models on the test site, and is not saved", async () => {
  env = { ...env, PRIVATE_SITE: "true" };
  await addKey();
  const form = new FormData();
  form.set("photo", new File([JPEG], "a.jpg", { type: "image/jpeg" }));
  for (const m of ["gemma-4", "claude-haiku", "claude-opus", "made-up"]) form.append("model", m);
  const res = await call("/simulate/photo", { method: "POST", body: form }, testSite as typeof worker);
  const html = (await res.text()).replaceAll("&#39;", "'");
  expect(html.match(/<dt>Product/g)).toHaveLength(3);
  expect(html).toContain("Bush's Best");
  expect(html).toContain("Claude's");
  expect(html).toContain("$0.00013"); // 1000 in and 100 out, on Gemma
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM scan_photos").first("n")).toBe(0);
});

describe("what a photo says is only ever text", () => {
  test("markup is shown as text, and long or odd values are cut down", async () => {
    gemma = () => chat(JSON.stringify({ ...READ, product: "<img src=x onerror=alert(1)>", other: "x".repeat(5000), extra: "ignored" }));
    const { id } = await scan(null);
    await photo(id);
    expect(await page(`/scans/${id}`)).not.toContain("<img src=x");
    const saved = JSON.parse((await reading(id)).reading);
    expect(saved.other).toHaveLength(300);
    expect(saved).not.toHaveProperty("extra");
  });

  test("answers are tidied", () => {
    expect(parseAnswer('Here:\n```json\n{"brand":"N/A","product":"Soap\\u0000\\n bar","pack_count":3}\n```')).toMatchObject({
      brand: "", product: "Soap bar", pack_count: "3", size: "",
    });
    expect(cleanReading({ pack_count: "1" }).pack_count).toBe("");
    expect(cleanReading(null).product).toBe("");
    expect(() => parseAnswer("no")).toThrow();
  });

  test("names don't repeat the brand", () => {
    const r = cleanReading({ brand: "Tide", product: "Tide Pods", variety: "Spring Meadow", pack_count: "42 ct" });
    expect(searchWords(r)).toBe("Tide Pods Spring Meadow");
    expect(fullName(r)).toBe("Tide Pods, Spring Meadow, pack of 42");
  });
});

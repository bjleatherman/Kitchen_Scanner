import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Child } from "hono/jsx";
import { secureHeaders } from "hono/secure-headers";
import { deviceApi } from "./device-api";
import type { Env } from "./env";
import {
  authorizeUrl, finishSignIn, krogerConfigured, KrogerUnavailable, searchByName, type KrogerProduct,
} from "./kroger";
import { requirePerson } from "./login";
import {
  addListEntry, confirmInCart, dismissScan, getScan, pickProduct, putOnList, retryScan, runScheduled,
  setItemProduct, type Scan,
} from "./scans";
import { getSettings, saveSettings } from "./settings";
import {
  EditItem, Identify, Items, List, Page, Scans, Settings,
  type DeviceStatus, type ItemRow, type ListRow, type ScanRow,
} from "./views";

type App = { Bindings: Env };
type Ctx = Context<App>;

const app = new Hono<App>();

app.route("/api/device", deviceApi);

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "https:"],
      // Connecting Kroger submits a form here that redirects to Kroger's sign-in page.
      formAction: ["'self'", "https://api.kroger.com", "https://login.kroger.com"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
    },
  }),
);
app.use(requirePerson);

const page = (c: Ctx, title: string, body: Child, notice?: string) =>
  c.html(<Page title={title} path={c.req.path} notice={notice}>{body}</Page>);

function when(c: Ctx) {
  const timeZone = (c.req.raw.cf?.timezone as string | undefined) ?? "UTC";
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  return (ms: number) => format.format(ms);
}

async function text(c: Ctx, field: string, max = 200): Promise<string> {
  const v = (await c.req.parseBody())[field];
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

const SCAN_ROWS = `
  SELECT s.*, i.name AS item_name, i.image_url,
    EXISTS (SELECT 1 FROM scan_photos p WHERE p.scan_id = s.id) AS has_photo
  FROM scans s LEFT JOIN items i ON i.gtin = s.gtin`;

// ---- Scans ----

app.get("/", async (c) => {
  const attention = await c.env.DB.prepare(
    `${SCAN_ROWS} WHERE s.status IN ('needs_you', 'failed', 'check_cart') ORDER BY s.scanned_at DESC LIMIT 50`,
  ).all<ScanRow>();
  const recent = await c.env.DB.prepare(
    `${SCAN_ROWS} WHERE s.status NOT IN ('needs_you', 'failed', 'check_cart') ORDER BY s.scanned_at DESC LIMIT 50`,
  ).all<ScanRow>();
  return page(c, "Scans", <Scans attention={attention.results} recent={recent.results} when={when(c)} />);
});

async function search(c: Ctx, query: string): Promise<{ results: KrogerProduct[]; error?: string }> {
  if (!query) return { results: [] };
  if (!krogerConfigured(c.env)) return { results: [], error: "Kroger is not set up yet." };
  try {
    return { results: await searchByName(c.env, query) };
  } catch (e) {
    if (e instanceof KrogerUnavailable) return { results: [], error: `${e.message}. Try again in a minute.` };
    throw e;
  }
}

app.get("/scans/:id", async (c) => {
  const scan = await c.env.DB.prepare(`${SCAN_ROWS} WHERE s.id = ?`).bind(c.req.param("id")).first<ScanRow>();
  if (!scan) return c.notFound();
  if (scan.status !== "needs_you") return c.redirect("/");
  const waiting = scan.gtin
    ? await c.env.DB.prepare("SELECT COUNT(*) FROM scans WHERE gtin = ? AND status = 'needs_you'")
        .bind(scan.gtin).first<number>("COUNT(*)")
    : 1;
  const query = c.req.query("q") ?? scan.item_name ?? "";
  return page(
    c,
    "What is this?",
    <Identify
      scan={scan}
      waiting={waiting ?? 1}
      picker={{ action: `/scans/${scan.id}/pick`, button: "Add this", query, ...(await search(c, query)) }}
    />,
  );
});

app.get("/scans/:id/photo", async (c) => {
  const row = await c.env.DB.prepare("SELECT jpeg FROM scan_photos WHERE scan_id = ?")
    .bind(c.req.param("id")).first<{ jpeg: number[] }>();
  if (!row) return c.notFound();
  return c.body(new Uint8Array(row.jpeg), 200, {
    "Content-Type": "image/jpeg",
    "Cache-Control": "private, max-age=3600",
  });
});

async function pickedProduct(c: Ctx) {
  const id = await text(c, "id");
  const name = await text(c, "name");
  return /^\d{13}$/.test(id) && name ? { id, name, size: (await text(c, "size")) || null } : null;
}

const scanAction = (path: string, act: (c: Ctx, scan: Scan) => Promise<unknown>) =>
  app.post(`/scans/:id/${path}`, async (c) => {
    const scan = await getScan(c.env, c.req.param("id")!);
    if (!scan) return c.notFound();
    // Finish even if the browser goes away, so a cart add is never cut off half way.
    const work = act(c, scan);
    c.executionCtx.waitUntil(work.catch(() => {}));
    await work;
    return c.redirect("/", 303);
  });

scanAction("pick", async (c, scan) => {
  const product = await pickedProduct(c);
  if (product) await pickProduct(c.env, scan, product);
});
scanAction("list", async (c, scan) => {
  const name = await text(c, "name");
  if (name) await putOnList(c.env, scan, name);
});
scanAction("retry", (c, scan) => retryScan(c.env, scan));
scanAction("in-cart", (c, scan) => confirmInCart(c.env, scan));
scanAction("dismiss", (c, scan) => dismissScan(c.env, scan));

// ---- Shopping list ----

app.get("/list", async (c) => {
  const sent = await c.env.DB.prepare(
    `SELECT MIN(id) AS id, MAX(product_name) AS name, COUNT(*) AS count FROM scans
     WHERE status = 'added' AND bought_at IS NULL GROUP BY product_id ORDER BY name`,
  ).all<ListRow>();
  const elsewhere = await c.env.DB.prepare(
    `SELECT s.id, COALESCE(i.name, s.product_name, s.gtin) AS name, 1 AS count
     FROM scans s LEFT JOIN items i ON i.gtin = s.gtin
     WHERE s.status = 'listed' AND s.bought_at IS NULL ORDER BY s.scanned_at`,
  ).all<ListRow>();
  return page(c, "Shopping list", <List sent={sent.results} elsewhere={elsewhere.results} />);
});

app.post("/list", async (c) => {
  const name = await text(c, "name");
  if (name) await addListEntry(c.env, name);
  return c.redirect("/list", 303);
});

app.post("/list/bought", async (c) => {
  await c.env.DB.prepare("UPDATE scans SET bought_at = ? WHERE status = 'added' AND bought_at IS NULL")
    .bind(Date.now()).run();
  return c.redirect("/list", 303);
});

app.post("/list/:id/bought", async (c) => {
  await c.env.DB.prepare("UPDATE scans SET bought_at = ? WHERE id = ? AND status = 'listed'")
    .bind(Date.now(), c.req.param("id")).run();
  return c.redirect("/list", 303);
});

// ---- Saved items ----

const ITEM_ROWS = `
  SELECT i.gtin, i.name, i.size, i.source, i.buy_mode, p.name AS product_name, p.size AS product_size
  FROM items i LEFT JOIN store_products p ON p.gtin = i.gtin AND p.store = 'kroger'`;

app.get("/items", async (c) => {
  const items = await c.env.DB.prepare(`${ITEM_ROWS} ORDER BY i.name IS NULL, i.name LIMIT 500`).all<ItemRow>();
  return page(c, "Items", <Items items={items.results} />);
});

app.get("/items/:gtin", async (c) => {
  const item = await c.env.DB.prepare(`${ITEM_ROWS} WHERE i.gtin = ?`).bind(c.req.param("gtin")).first<ItemRow>();
  if (!item) return c.notFound();
  const query = c.req.query("q") ?? "";
  return page(
    c,
    item.name ?? "Unnamed item",
    <EditItem
      item={item}
      picker={{ action: `/items/${item.gtin}/product`, button: "Buy this", query, ...(await search(c, query)) }}
    />,
  );
});

app.post("/items/:gtin", async (c) => {
  const name = await text(c, "name");
  const mode = (await text(c, "buy_mode")) === "list" ? "list" : "kroger";
  if (name) {
    await c.env.DB.prepare("UPDATE items SET name = ?, buy_mode = ?, updated_at = ? WHERE gtin = ?")
      .bind(name, mode, Date.now(), c.req.param("gtin")).run();
  }
  return c.redirect(`/items/${encodeURIComponent(c.req.param("gtin"))}`, 303);
});

app.post("/items/:gtin/product", async (c) => {
  const gtin = c.req.param("gtin");
  const exists = await c.env.DB.prepare("SELECT 1 FROM items WHERE gtin = ?").bind(gtin).first();
  const product = await pickedProduct(c);
  if (!exists) return c.notFound();
  if (product) await setItemProduct(c.env, gtin, product);
  return c.redirect(`/items/${gtin}`, 303);
});

// ---- Settings and the Kroger connection ----

const NOTICES: Record<string, string> = {
  saved: "Saved.",
  connected: "Kroger is connected.",
  "connect-failed": "Kroger didn't finish connecting. Please try again.",
};

app.get("/settings", async (c) => {
  const auth = await c.env.DB.prepare("SELECT needs_reconnect FROM kroger_auth WHERE id = 1")
    .first<{ needs_reconnect: number }>();
  const device = await c.env.DB.prepare("SELECT * FROM device_status WHERE id = 1").first<DeviceStatus>();
  const kroger = !krogerConfigured(c.env)
    ? "not_set_up" : !auth ? "disconnected" : auth.needs_reconnect ? "reconnect" : "connected";
  return page(
    c,
    "Settings",
    <Settings settings={await getSettings(c.env)} device={device} kroger={kroger} when={when(c)} />,
    NOTICES[c.req.query("notice") ?? ""],
  );
});

app.post("/settings", async (c) => {
  await saveSettings(c.env, await c.req.parseBody());
  return c.redirect("/settings?notice=saved", 303);
});

const redirectUri = (c: Ctx) => c.env.KROGER_REDIRECT_URI || `${new URL(c.req.url).origin}/kroger/callback`;

app.post("/kroger/connect", (c) => {
  const state = crypto.randomUUID();
  setCookie(c, "kroger_state", state, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    path: "/kroger",
    maxAge: 600,
  });
  return c.redirect(authorizeUrl(c.env, redirectUri(c), state), 303);
});

app.get("/kroger/callback", async (c) => {
  const expected = getCookie(c, "kroger_state");
  deleteCookie(c, "kroger_state", { path: "/kroger" });
  const { code, state } = c.req.query();
  if (!code || !expected || state !== expected) return c.redirect("/settings?notice=connect-failed");
  try {
    await finishSignIn(c.env, code, redirectUri(c));
  } catch (e) {
    console.error("Kroger sign-in failed", e instanceof Error ? e.message : e);
    return c.redirect("/settings?notice=connect-failed");
  }
  return c.redirect("/settings?notice=connected");
});

app.post("/kroger/disconnect", async (c) => {
  await c.env.DB.prepare("DELETE FROM kroger_auth").run();
  return c.redirect("/settings", 303);
});

export default {
  fetch: app.fetch,
  scheduled: (_event, env, ctx) => ctx.waitUntil(runScheduled(env)),
} satisfies ExportedHandler<Env>;

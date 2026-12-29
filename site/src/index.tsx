import { Hono } from "hono";
import type { Child } from "hono/jsx";
import { secureHeaders } from "hono/secure-headers";
import {
  acceptInvite, createInvite, deleteAccount, findInvite, hasOwnData, members, removeMember,
} from "./accounts";
import { deviceApi } from "./device-api";
import type { App, Ctx, Env } from "./env";
import {
  authorizeUrl, disconnect, finishSignIn, krogerConfigured, krogerStatus, KrogerUnavailable, searchByName,
  type KrogerProduct,
} from "./kroger";
import {
  auth, devLogin, finishState, googleReady, rememberInvite, requireUser, sameSiteOnly, startState,
} from "./login";
import {
  addListEntry, confirmInCart, dismissScan, getScan, pickProduct, putOnList, retryScan, runScheduled,
  setItemProduct, type Picked, type Scan,
} from "./scans";
import { createPairingCode, listScanners, PAIRING_MINUTES, removeScanner, saveScanner } from "./scanners";
import {
  DeleteAccount, EditItem, Identify, InviteLink, Items, Join, List, Page, PairingCode, Scans, Settings, SignIn,
  type ItemRow, type ListRow, type ScanRow,
} from "./views";

const app = new Hono<App>();

app.route("/api/device", deviceApi);

app.use(
  secureHeaders({
    // Not "no-referrer": browsers then send "Origin: null" with forms, and sameSiteOnly refuses them.
    referrerPolicy: "same-origin",
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "https:"],
      // These buttons submit a form here that redirects to Google's or Kroger's sign-in page.
      formAction: ["'self'", "https://accounts.google.com", "https://api.kroger.com", "https://login.kroger.com"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
    },
  }),
);
app.use(async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "private, no-store");
});
app.use(sameSiteOnly);

const page = (c: Ctx, title: string, body: Child, options: { notice?: string; signedOut?: boolean } = {}) =>
  c.html(<Page title={title} path={c.req.path} {...options}>{body}</Page>);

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

// ---- Open to everyone ----

app.route("/auth", auth);

const signInPage = (c: Ctx, invited: boolean) =>
  page(
    c,
    "Kitchen Scanner",
    <SignIn
      google={googleReady(c.env)}
      dev={devLogin(c.env)}
      failed={c.req.query("failed") !== undefined}
      invited={invited}
    />,
    { signedOut: true },
  );

app.get("/login", (c) => signInPage(c, false));

// ---- Everything below needs an account ----

app.use(async (c, next) => {
  // An invited person may not have an account yet, so remember where they were going.
  const invite = c.req.method === "GET" ? c.req.path.match(/^\/join\/([0-9a-f]{64})$/)?.[1] : undefined;
  if (invite) rememberInvite(c, invite);
  return next();
});
app.use(requireUser);

const household = (c: Ctx) => c.var.user.household_id;

const SCAN_ROWS = `
  SELECT s.*, COALESCE(i.name, c.name) AS item_name, c.image_url,
    EXISTS (SELECT 1 FROM scan_photos p WHERE p.household_id = s.household_id AND p.scan_id = s.id) AS has_photo
  FROM scans s
  LEFT JOIN items i ON i.household_id = s.household_id AND i.gtin = s.gtin
  LEFT JOIN catalog c ON c.gtin = s.gtin
  WHERE s.household_id = ?`;
const ATTENTION = "('needs_you', 'failed', 'check_cart')";

app.get("/", async (c) => {
  const attention = await c.env.DB.prepare(
    `${SCAN_ROWS} AND s.status IN ${ATTENTION} ORDER BY s.scanned_at DESC LIMIT 50`,
  ).bind(household(c)).all<ScanRow>();
  const recent = await c.env.DB.prepare(
    `${SCAN_ROWS} AND s.status NOT IN ${ATTENTION} ORDER BY s.scanned_at DESC LIMIT 50`,
  ).bind(household(c)).all<ScanRow>();
  return page(c, "Scans", <Scans attention={attention.results} recent={recent.results} when={when(c)} />);
});

async function search(c: Ctx, query: string): Promise<{ results: KrogerProduct[]; error?: string }> {
  if (!query) return { results: [] };
  if (!krogerConfigured(c.env)) return { results: [], error: "Kroger is not set up yet." };
  const { success } = await c.env.LIMIT_SEARCH.limit({ key: household(c) });
  if (!success) return { results: [], error: "That's a lot of searches. Try again in a minute." };
  try {
    return { results: await searchByName(c.env, query) };
  } catch (e) {
    if (e instanceof KrogerUnavailable) return { results: [], error: `${e.message}. Try again in a minute.` };
    throw e;
  }
}

app.get("/scans/:id", async (c) => {
  const scan = await c.env.DB.prepare(`${SCAN_ROWS} AND s.id = ?`)
    .bind(household(c), c.req.param("id")).first<ScanRow>();
  if (!scan) return c.notFound();
  if (scan.status !== "needs_you") return c.redirect("/");
  const waiting = scan.gtin
    ? await c.env.DB.prepare(
        "SELECT COUNT(*) AS n FROM scans WHERE household_id = ? AND gtin = ? AND status = 'needs_you'",
      ).bind(household(c), scan.gtin).first<number>("n")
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
  const row = await c.env.DB.prepare("SELECT jpeg FROM scan_photos WHERE household_id = ? AND scan_id = ?")
    .bind(household(c), c.req.param("id")).first<{ jpeg: number[] }>();
  if (!row) return c.notFound();
  return c.body(new Uint8Array(row.jpeg), 200, {
    "Content-Type": "image/jpeg",
    "Cache-Control": "private, max-age=3600",
  });
});

async function pickedProduct(c: Ctx): Promise<Picked | null> {
  const id = await text(c, "id");
  const name = await text(c, "name");
  return /^\d{13}$/.test(id) && name ? { id, name, size: (await text(c, "size")) || null } : null;
}

const scanAction = (path: string, act: (c: Ctx, scan: Scan) => Promise<unknown>) =>
  app.post(`/scans/:id/${path}`, async (c) => {
    const scan = await getScan(c.env, household(c), c.req.param("id")!);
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
     WHERE household_id = ? AND status = 'added' AND bought_at IS NULL GROUP BY product_id ORDER BY name`,
  ).bind(household(c)).all<ListRow>();
  const elsewhere = await c.env.DB.prepare(
    `SELECT s.id, COALESCE(i.name, s.product_name, s.gtin) AS name, 1 AS count
     FROM scans s LEFT JOIN items i ON i.household_id = s.household_id AND i.gtin = s.gtin
     WHERE s.household_id = ? AND s.status = 'listed' AND s.bought_at IS NULL ORDER BY s.scanned_at`,
  ).bind(household(c)).all<ListRow>();
  return page(c, "Shopping list", <List sent={sent.results} elsewhere={elsewhere.results} />);
});

app.post("/list", async (c) => {
  const name = await text(c, "name");
  if (name) await addListEntry(c.env, household(c), name);
  return c.redirect("/list", 303);
});

app.post("/list/bought", async (c) => {
  await c.env.DB.prepare(
    "UPDATE scans SET bought_at = ? WHERE household_id = ? AND status = 'added' AND bought_at IS NULL",
  ).bind(Date.now(), household(c)).run();
  return c.redirect("/list", 303);
});

app.post("/list/:id/bought", async (c) => {
  await c.env.DB.prepare("UPDATE scans SET bought_at = ? WHERE household_id = ? AND id = ? AND status = 'listed'")
    .bind(Date.now(), household(c), c.req.param("id")).run();
  return c.redirect("/list", 303);
});

// ---- Saved items ----

const ITEM_ROWS = `
  SELECT i.gtin, COALESCE(i.name, c.name) AS name, CASE WHEN i.name IS NULL THEN c.source END AS source, i.buy_mode,
    CASE WHEN p.product_id IS NOT NULL THEN p.name WHEN c.kroger_id IS NOT NULL THEN c.name END AS product_name,
    CASE WHEN p.product_id IS NOT NULL THEN p.size WHEN c.kroger_id IS NOT NULL THEN c.size END AS product_size
  FROM items i
  LEFT JOIN catalog c ON c.gtin = i.gtin
  LEFT JOIN store_products p ON p.household_id = i.household_id AND p.gtin = i.gtin AND p.store = 'kroger'
  WHERE i.household_id = ?`;

app.get("/items", async (c) => {
  const items = await c.env.DB.prepare(`${ITEM_ROWS} ORDER BY COALESCE(i.name, c.name) IS NULL, COALESCE(i.name, c.name) LIMIT 500`)
    .bind(household(c)).all<ItemRow>();
  return page(c, "Items", <Items items={items.results} />);
});

app.get("/items/:gtin", async (c) => {
  const item = await c.env.DB.prepare(`${ITEM_ROWS} AND i.gtin = ?`)
    .bind(household(c), c.req.param("gtin")).first<ItemRow>();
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
  const gtin = c.req.param("gtin");
  const name = await text(c, "name");
  const mode = (await text(c, "buy_mode")) === "list" ? "list" : "kroger";
  const saved = await c.env.DB.prepare(
    `UPDATE items SET name = COALESCE(NULLIF(?, ''), name), buy_mode = ?, updated_at = ?
     WHERE household_id = ? AND gtin = ?`,
  ).bind(name, mode, Date.now(), household(c), gtin).run();
  return saved.meta.changes ? c.redirect(`/items/${gtin}`, 303) : c.notFound();
});

app.post("/items/:gtin/product", async (c) => {
  const gtin = c.req.param("gtin");
  const exists = await c.env.DB.prepare("SELECT 1 FROM items WHERE household_id = ? AND gtin = ?")
    .bind(household(c), gtin).first();
  if (!exists) return c.notFound();
  const product = await pickedProduct(c);
  if (product) await setItemProduct(c.env, household(c), gtin, product);
  return c.redirect(`/items/${gtin}`, 303);
});

// ---- Settings ----

const NOTICES: Record<string, string> = {
  saved: "Saved.",
  joined: "You've joined the household.",
  connected: "Kroger is connected.",
  "connect-failed": "Kroger didn't finish connecting. Please try again.",
};

app.get("/settings", async (c) =>
  page(
    c,
    "Settings",
    <Settings
      scanners={await listScanners(c.env, household(c))}
      kroger={await krogerStatus(c.env, household(c))}
      members={await members(c.env, household(c))}
      me={c.var.user.id}
      when={when(c)}
    />,
    { notice: NOTICES[c.req.query("notice") ?? ""] },
  ),
);

app.post("/scanners/new", async (c) =>
  page(
    c,
    "Add a scanner",
    <PairingCode code={await createPairingCode(c.env, household(c))} minutes={PAIRING_MINUTES} />,
  ),
);
app.post("/scanners/:id", async (c) => {
  await saveScanner(c.env, household(c), c.req.param("id"), await c.req.parseBody());
  return c.redirect("/settings?notice=saved", 303);
});
app.post("/scanners/:id/remove", async (c) => {
  await removeScanner(c.env, household(c), c.req.param("id"));
  return c.redirect("/settings", 303);
});

app.post("/household/invite", async (c) =>
  page(
    c,
    "Invite someone",
    <InviteLink link={new URL(`/join/${await createInvite(c.env, c.var.user)}`, c.env.SITE_URL).href} />,
  ),
);
app.post("/household/:id/remove", async (c) => {
  await removeMember(c.env, household(c), c.req.param("id"));
  return c.redirect("/settings", 303);
});

app.get("/join/:token", async (c) => {
  const invite = await findInvite(c.env, c.req.param("token"));
  if (!invite) return page(c, "Invite", <p>This invite has expired or was already used. Ask for a new one.</p>);
  if (invite.household_id === household(c)) return c.redirect("/settings");
  return page(
    c,
    "Join a household",
    <Join token={c.req.param("token")} from={invite.invited_by} blocked={await hasOwnData(c.env, c.var.user)} />,
  );
});
app.post("/join/:token", async (c) => {
  if (await hasOwnData(c.env, c.var.user)) return c.redirect(`/join/${c.req.param("token")}`, 303);
  const joined = await acceptInvite(c.env, c.var.user, c.req.param("token"));
  return c.redirect(joined ? "/settings?notice=joined" : `/join/${c.req.param("token")}`, 303);
});

app.get("/account/delete", async (c) =>
  page(c, "Delete account", <DeleteAccount last={(await members(c.env, household(c))).length === 1} />),
);
app.post("/account/delete", async (c) => {
  await deleteAccount(c.env, c.var.user);
  return c.redirect("/login", 303);
});

// ---- The household's Kroger connection ----

app.post("/kroger/connect", (c) => c.redirect(authorizeUrl(c.env, startState(c, "kroger_state")), 303));

app.get("/kroger/callback", async (c) => {
  const started = finishState(c, "kroger_state");
  const code = c.req.query("code");
  if (!started || !code) return c.redirect("/settings?notice=connect-failed");
  try {
    await finishSignIn(c.env, household(c), code);
  } catch (e) {
    console.error("Kroger sign-in failed", e instanceof Error ? e.message : e);
    return c.redirect("/settings?notice=connect-failed");
  }
  return c.redirect("/settings?notice=connected");
});

app.post("/kroger/disconnect", async (c) => {
  await disconnect(c.env, household(c));
  return c.redirect("/settings", 303);
});

export default {
  fetch: app.fetch,
  scheduled: (_event, env, ctx) => ctx.waitUntil(runScheduled(env)),
} satisfies ExportedHandler<Env>;

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Child } from "hono/jsx";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import {
  acceptInvite, createInvite, deleteAccount, findInvite, hasOwnData, members, removeMember,
} from "./accounts";
import { parseBarcode } from "./barcode";
import { lookUp } from "./catalog";
import { deviceApi } from "./device-api";
import { DAY, type App, type Ctx } from "./env";
import {
  authorizeUrl, disconnect, findStores, finishSignIn, krogerConfigured, krogerStatus, KrogerUnavailable,
  type KrogerProduct, type KrogerStore,
} from "./kroger";
import {
  auth, devLogin, finishState, googleReady, hasInvite, rememberInvite, requireUser, sameSiteOnly, setSafeCookie, startState, takeCookie,
} from "./login";
import {
  addListEntry, confirmInCart, describeItem, dismissScan, getScan, pickProduct, putOnList, retryScan, setItemProduct, undoDismiss, useBarcode,
  type Picked, type Scan,
} from "./scans";
import {
  chooseReaders, cleanReading, fullName, loadAi, queueReading, readPhoto, READING_STATE, removeKey, saveClaudeKey, searchWords, sawProduct, type Reading,
} from "./photo-reader";
import { fromHex } from "./jpeg";
import { hasRoom, isJpeg, MAX_PHOTO, pictureOfItem, readPicture, removePicture, savePicture } from "./pictures";
import { canAddScanner, createPairingCode, listScanners, ONLINE_FOR, PAIRING_MINUTES, removeScanner, saveScanner } from "./scanners";
import {
  checkStock, getStore, knownStock, setFulfillment, setStore, warmStock, type HouseholdStore,
} from "./stock";
import { searchOrSimilar } from "./similar";
import { Page, type Flash, type PageOptions } from "./ui";
import {
  DeleteAccount, detailsOf, EditItem, EditScanner, headline, Identify, InviteLink, Items, Join, List, Lost, PairingCode, PhotoReading, scannerLead, Scans,
  Settings, SignIn, StorePage, Summary, type Clock, type HomeData, type ItemRow, type ReadNumber, type ListRow, type ScanRow,
} from "./views";

/** The whole site. index.ts puts it live, and test-site.tsx adds the simulate page to it. */
export const app = new Hono<App>();

app.route("/api/device", deviceApi);

app.use(
  secureHeaders({
    // Not "no-referrer": browsers then send "Origin: null" with forms, and sameSiteOnly refuses them.
    referrerPolicy: "same-origin",
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      styleSrc: ["'self'"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      manifestSrc: ["'self'"],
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
// Far above what any form needs. Those that take a photo have their own, lower limit.
app.use(bodyLimit({ maxSize: 10_000_000, onError: (c) => c.text("That's too large", 413) }));

// ---- A message carried over to the next page ----

const flash = (c: Ctx, f: Flash) => setSafeCookie(c, "flash", JSON.stringify(f), 60);

function takeFlash(c: Ctx): Flash | undefined {
  try {
    const f = JSON.parse(takeCookie(c, "flash") ?? "null") as Flash | null;
    return typeof f?.text === "string" ? f : undefined;
  } catch {
    return undefined;
  }
}

export const page = (c: Ctx, title: string, body: Child, options: PageOptions = {}) =>
  c.html(<Page title={title} path={c.req.path} flash={takeFlash(c)} {...options}>{body}</Page>);

function clock(c: Ctx): Clock {
  const timeZone = (c.req.raw.cf?.timezone as string | undefined) ?? "UTC";
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const date = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" });
  const today = date.format(Date.now());
  const yesterday = date.format(Date.now() - DAY);
  return {
    time: (ms) => time.format(ms),
    day: (ms) => {
      const day = date.format(ms);
      if (Date.now() - ms > 7 * DAY) return day;
      return day === today ? "Today" : day === yesterday ? "Yesterday" : day;
    },
  };
}

async function text(c: Ctx, field: string, max = 200): Promise<string> {
  const v = (await c.req.parseBody())[field];
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** Pictures and the scanner get a plain answer, and people get a page. */
const wantsPage = (c: Ctx) => c.req.header("Accept")?.includes("text/html") && !c.req.path.startsWith("/api/");

app.notFound((c) => {
  if (!wantsPage(c)) return c.text("404 Not Found", 404);
  c.status(404);
  return page(c, "Not here", <Lost>It may have been removed, or the link is wrong.</Lost>, { signedOut: !c.var.user });
});
app.onError((e, c) => {
  if (e instanceof HTTPException) return e.getResponse();
  console.error(e);
  if (!wantsPage(c)) return c.text("Internal Server Error", 500);
  c.status(500);
  return page(c, "That didn't work", <Lost>Something went wrong on this site. Go back and try again in a minute.</Lost>, { signedOut: !c.var.user });
});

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
      refused={c.req.query("refused") !== undefined}
    />,
    {
      signedOut: true,
      heading: invited ? "You're invited" : "Used it up? Scan it.",
      lead: invited
        ? "Sign in to join the household you were invited to."
        : "Hold it up on its way to the trash, and the replacement goes into your Kroger cart.",
    },
  );

app.get("/login", (c) => signInPage(c, hasInvite(c)));

// ---- Everything below needs an account ----

app.use(async (c, next) => {
  // An invited person may not have an account yet, so remember where they were going.
  const invite = c.req.method === "GET" ? c.req.path.match(/^\/join\/([0-9a-f]{64})$/)?.[1] : undefined;
  if (invite) rememberInvite(c, invite);
  return next();
});
app.use(requireUser);

const household = (c: Ctx) => c.var.user.household_id;

/** The scan whose row in a table of photos belongs to scan s: its own, or that of another waiting scan of the same barcode. */
const sharedBy = (table: string) => `COALESCE(
    (SELECT o.scan_id FROM ${table} o WHERE o.household_id = s.household_id AND o.scan_id = s.id),
    CASE WHEN s.status = 'needs_you' THEN (SELECT o.scan_id FROM scans w JOIN ${table} o ON o.household_id = w.household_id AND o.scan_id = w.id
      WHERE w.household_id = s.household_id AND w.gtin = s.gtin AND w.status = 'needs_you' LIMIT 1) END)`;
const SCAN_ROWS = `
  SELECT s.*, COALESCE(i.name, c.name) AS item_name, i.details, c.kroger_id, c.source,
    c.brand AS database_brand, c.name AS database_name, c.size AS database_size,
    k.size AS kroger_size, k.image_url AS kroger_picture, ${pictureOfItem("s")} AS image_url,
    ${sharedBy("scan_photos")} AS photo_id,
    EXISTS (SELECT 1 FROM barcode_photos b WHERE b.household_id = s.household_id AND b.scan_id = s.id) AS barcode_photo,
    p.problem AS reading_problem, ${READING_STATE} AS reading_state, p.reading
  FROM scans s
  LEFT JOIN items i ON i.household_id = s.household_id AND i.gtin = s.gtin
  LEFT JOIN catalog c ON c.gtin = s.gtin
  LEFT JOIN kroger_products k ON k.product_id = COALESCE(s.product_id, c.kroger_id)
  LEFT JOIN photo_readings p ON p.household_id = s.household_id AND p.scan_id = ${sharedBy("photo_readings")}
  WHERE s.household_id = ?`;
const ATTENTION = "('needs_you', 'failed', 'check_cart')";

app.get("/", async (c) => {
  // The + makes it find these by status. Otherwise it goes through every scan by date, looking for 50.
  const attention = await c.env.DB.prepare(
    `${SCAN_ROWS} AND s.status IN ${ATTENTION} AND s.bought_at IS NULL ORDER BY +s.scanned_at DESC LIMIT 50`,
  ).bind(household(c)).all<ScanRow>();
  const recent = await c.env.DB.prepare(
    `${SCAN_ROWS} AND s.status NOT IN ${ATTENTION} ORDER BY s.scanned_at DESC LIMIT 50`,
  ).bind(household(c)).all<ScanRow>();
  const store = await getStore(c.env, household(c));
  const data: HomeData = {
    attention: attention.results,
    recent: recent.results,
    store,
    // Only what is already known, so that the first page never waits for Kroger.
    stock: store
      ? await knownStock(c.env, store, recent.results.flatMap((s) => (s.status === "added" && !s.bought_at && s.product_id) || []))
      : new Map(),
    scanners: await listScanners(c.env, household(c)),
    kroger: await krogerStatus(c.env, household(c)),
    inCart: (await c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM scans WHERE household_id = ? AND status = 'added' AND bought_at IS NULL",
    ).bind(household(c)).first<number>("n")) ?? 0,
  };
  return page(c, "Scans", <Scans {...data} clock={clock(c)} />, {
    heading: headline(data), lead: <Summary {...data} />, notice: NOTICES[c.req.query("notice") ?? ""],
  });
});

/** Changes whenever the newest scans or the scanners do, or one goes online or offline. public/app.js asks every few seconds. */
app.get("/live", async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM scanners WHERE household_id = ?) AS scanners,
       (SELECT COUNT(*) FROM scanners WHERE household_id = ? AND last_seen > ?) AS online,
       (SELECT group_concat(s.id || s.status || COALESCE(t.checked_at, '')) FROM
         (SELECT id, status, product_id FROM scans WHERE household_id = ? ORDER BY scanned_at DESC LIMIT 20) s
         LEFT JOIN stock t ON t.product_id = s.product_id
           AND t.location_id = (SELECT location_id FROM kroger_store WHERE household_id = ?)) AS scans,
       (SELECT group_concat(scan_id || state) FROM
         (SELECT p.scan_id, ${READING_STATE} AS state FROM photo_readings p WHERE household_id = ? ORDER BY created_at DESC LIMIT 20)) AS readings`,
  ).bind(household(c), household(c), Date.now() - ONLINE_FOR, household(c), household(c), household(c)).first();
  return c.json(row);
});

async function limited<T>(c: Ctx, query: string, find: () => Promise<T[]>): Promise<{ results: T[]; error?: string }> {
  if (!query) return { results: [] };
  if (!krogerConfigured(c.env)) return { results: [], error: "Kroger is not set up yet." };
  const { success } = await c.env.LIMIT_SEARCH.limit({ key: household(c) });
  if (!success) return { results: [], error: "That's a lot of searches. Try again in a minute." };
  try {
    return { results: await find() };
  } catch (e) {
    if (e instanceof KrogerUnavailable) return { results: [], error: `${e.message}. Try again in a minute.` };
    throw e;
  }
}

/** `known` is what is known about the item. It helps to find similar ones, unless something else was typed. */
async function search(c: Ctx, query: string, store: HouseholdStore | null, known: Reading | null) {
  let similar = false;
  const found = await limited<KrogerProduct>(c, query, async () => {
    const details = known && query === searchWords(known) ? known : null;
    const f = await searchOrSimilar(c.env, store, query, details);
    similar = f.similar;
    return f.results;
  });
  return { store, similar, ...found };
}

const SEARCHED_FOR = ["brand", "product", "variety", "size", "category"] as const;

app.get("/scans/:id", async (c) => {
  const scan = await c.env.DB.prepare(`${SCAN_ROWS} AND s.id = ?`)
    .bind(household(c), c.req.param("id")).first<ScanRow>();
  if (!scan) return c.notFound();
  if (scan.status !== "needs_you") return c.redirect("/");
  // Scans of this same barcode, and how many different unknown items there are in all.
  const waiting = await c.env.DB.prepare(
    `SELECT SUM(gtin = ?) AS same, COUNT(DISTINCT COALESCE(gtin, id)) AS items
     FROM scans WHERE household_id = ? AND status = 'needs_you'`,
  ).bind(scan.gtin, household(c)).first<{ same: number | null; items: number }>();
  const after = (waiting?.items ?? 1) - 1;
  const lead = [scan.gtin && "Pick it once, and it's remembered.", after > 0 && `${after} more after this.`].filter(Boolean).join(" ");
  const saved = scan.details ? (JSON.parse(scan.details) as Reading) : null;
  const query = c.req.query("q") ?? (saved ? searchWords(saved) : scan.item_name) ?? "";
  // Without a barcode the details aren't saved, so the button that starts the search sends them along.
  const sent = cleanReading(pick(c.req.query(), SEARCHED_FOR));
  const known = sawProduct(sent) ? sent : saved;
  // Read by the AI, or typed in here and looked up a moment ago.
  const digits = c.req.query("code") ?? (scan.reading ? (JSON.parse(scan.reading) as Reading).barcode : "") ?? "";
  const gtin = parseBarcode(digits);
  const number = {
    digits,
    gtin,
    product: gtin
      ? await c.env.DB.prepare("SELECT name, size, image_url FROM catalog WHERE gtin = ? AND name IS NOT NULL")
          .bind(gtin).first<NonNullable<ReadNumber["product"]>>()
      : null,
  };
  return page(
    c,
    "What is this?",
    <Identify
      scan={scan}
      krogerFirst={krogerConfigured(c.env)}
      canRead={(await loadAi(c.env, household(c))).readers.length > 0}
      waiting={waiting?.same ?? 1}
      number={number}
      picker={{ action: `/scans/${scan.id}/pick`, button: "Add", query, remembered: scan.gtin !== null, ...(await search(c, query, await getStore(c.env, household(c)), known)) }}
    />,
    { back: { href: "/", label: "Scans" }, lead: lead || undefined },
  );
});

app.get("/scans/:id/:photo{photo|barcode-photo}", async (c) => {
  const table = c.req.param("photo") === "photo" ? "scan_photos" : "barcode_photos";
  const row = await c.env.DB.prepare(`SELECT hex(jpeg) AS jpeg FROM ${table} WHERE household_id = ? AND scan_id = ?`)
    .bind(household(c), c.req.param("id")).first<{ jpeg: string }>();
  if (!row) return c.notFound();
  return c.body(fromHex(row.jpeg), 200, {
    "Content-Type": "image/jpeg",
    "Cache-Control": "private, max-age=3600",
  });
});

async function pickedProduct(c: Ctx): Promise<Picked | null> {
  const id = await text(c, "id");
  const name = await text(c, "name");
  return /^\d{13}$/.test(id) && name ? { id, name, size: (await text(c, "size")) || null } : null;
}

/** Says what became of a scan, once someone has acted on it. */
function outcome(s: Scan): Flash {
  const name = s.product_name ?? "It";
  const because = s.detail ? `: ${s.detail}` : "";
  if (s.status === "added") return { text: `${name} is in your Kroger cart.` };
  if (s.status === "listed") return { text: `${name} is on your list.` };
  if (s.status === "queued") return { text: "Kroger isn't answering. This will be retried by itself.", bad: true };
  if (s.status === "check_cart") return { text: `Kroger gave no clear answer. Check your cart for ${s.product_name ?? "it"}.`, bad: true };
  return { text: `${name} wasn't added${because}.`, bad: true };
}

/** After identifying one scan, goes on to the next unknown one, if there is any. */
async function nextUnknown(c: Ctx): Promise<string> {
  const id = await c.env.DB.prepare(
    "SELECT id FROM scans WHERE household_id = ? AND status = 'needs_you' AND bought_at IS NULL ORDER BY scanned_at DESC LIMIT 1",
  ).bind(household(c)).first<string>("id");
  return id ? `/scans/${id}` : "/";
}

const scanAction = (path: string, act: (c: Ctx, scan: Scan) => Promise<Flash | void>) =>
  app.post(`/scans/:id/${path}`, async (c) => {
    const scan = await getScan(c.env, household(c), c.req.param("id")!);
    if (!scan) return c.notFound();
    // Finish even if the browser goes away, so a cart add is never cut off half way.
    const work = act(c, scan);
    c.executionCtx.waitUntil(work.catch(() => {}));
    const said = await work;
    const after = (await getScan(c.env, household(c), scan.id)) ?? scan;
    if (after.status === "added") c.executionCtx.waitUntil(warmStock(c.env, household(c), after.product_id));
    const shown = said ?? outcome(after);
    flash(c, shown);
    return c.redirect(!shown.bad && (await text(c, "flow")) === "next" ? await nextUnknown(c) : "/", 303);
  });

scanAction("pick", async (c, scan) => {
  const product = await pickedProduct(c);
  if (product) await pickProduct(c.env, scan, product);
});
/** What the photo says, as a person corrected it. */
app.post("/scans/:id/details", async (c) => {
  const scan = await getScan(c.env, household(c), c.req.param("id"));
  if (!scan) return c.notFound();
  if (scan.status !== "needs_you") return c.redirect("/", 303);
  const form = await c.req.parseBody();
  const details = cleanReading({ ...form, unsure: "" });
  if (!sawProduct(details)) {
    flash(c, { text: "Say what it is first.", bad: true });
    return c.redirect(`/scans/${scan.id}`, 303);
  }
  await describeItem(c.env, scan, details);
  if (form.then === "kroger") {
    return c.redirect(`/scans/${scan.id}?${new URLSearchParams({ q: searchWords(details), ...(!scan.gtin && pick(details, SEARCHED_FOR)) })}#find`, 303);
  }
  await putOnList(c.env, scan, fullName(details));
  flash(c, outcome((await getScan(c.env, household(c), scan.id)) ?? scan));
  return c.redirect(await nextUnknown(c), 303);
});

/** The number under a barcode that the scanner couldn't read, once a person has checked it. */
app.post("/scans/:id/barcode", async (c) => {
  const scan = await getScan(c.env, household(c), c.req.param("id"));
  if (!scan) return c.notFound();
  if (scan.status !== "needs_you" || scan.gtin) return c.redirect("/", 303);
  const code = (await text(c, "code")).replace(/\D/g, "");
  const gtin = parseBarcode(code);
  const again = (params: string) => c.redirect(`/scans/${scan.id}${params}#barcode`, 303);
  if (!gtin) {
    flash(c, { text: "Those digits don't add up, so at least one is wrong. Check them against the picture.", bad: true });
    return again(`?code=${code}`);
  }
  // Say what a new number is before anything is bought.
  if (gtin !== (await text(c, "shown"))) {
    // Each lookup can ask every database, and all households share their allowances.
    const { success } = await c.env.LIMIT_SEARCH.limit({ key: household(c) });
    if (!success) {
      flash(c, { text: "That's a lot of searches. Try again in a minute.", bad: true });
      return again(`?code=${code}`);
    }
    await lookUp(c.env, gtin).catch((e) => console.warn("Looking up a typed number failed:", e));
    return again(`?code=${code}`);
  }
  const work = useBarcode(c.env, scan, gtin);
  c.executionCtx.waitUntil(work.catch(() => {}));
  await work;
  const after = (await getScan(c.env, household(c), scan.id)) ?? scan;
  if (after.status === "needs_you") {
    flash(c, { text: "Barcode saved. Now say what it is, and it's known from then on." });
    return c.redirect(`/scans/${scan.id}`, 303);
  }
  if (after.status === "added") c.executionCtx.waitUntil(warmStock(c.env, household(c), after.product_id));
  flash(c, outcome(after));
  return c.redirect(outcome(after).bad ? "/" : await nextUnknown(c), 303);
});

app.post("/scans/:id/read", async (c) => {
  const scan = await getScan(c.env, household(c), c.req.param("id"));
  if (!scan) return c.notFound();
  const photo = await c.env.DB.prepare("SELECT 1 FROM scan_photos WHERE household_id = ? AND scan_id = ?")
    .bind(household(c), scan.id).first();
  if (photo && scan.status === "needs_you") {
    if (await queueReading(c.env, household(c), scan.id)) {
      c.executionCtx.waitUntil(readPhoto(c.env, household(c), scan.id));
    } else {
      flash(c, { text: "No more photos can be read today. You can still type in what it is.", bad: true });
    }
  }
  return c.redirect(`/scans/${scan.id}`, 303);
});

scanAction("retry", (c, scan) => retryScan(c.env, scan));
scanAction("in-cart", async (c, scan) => {
  await confirmInCart(c.env, scan);
});
scanAction("dismiss", async (c, scan) => {
  if (!(await dismissScan(c.env, scan))) return;
  return { text: "Dismissed.", undo: { action: `/scans/${scan.id}/undismiss`, fields: { was: scan.status } } };
});
scanAction("undismiss", async (c, scan) => {
  await undoDismiss(c.env, scan, await text(c, "was"));
  return { text: "It's back." };
});

// ---- Shopping list ----

/** Adds the name, picture and details to scans that were grouped into the lines of a list. */
const listRows = (scans: string, name: string, order: string) => `
  SELECT s.id, s.product_id, s.gtin, s.count, ${name} AS name, i.details, c.kroger_id,
    c.size AS database_size, k.size AS kroger_size, ${pictureOfItem("s")} AS image_url
  FROM (${scans}) s
  LEFT JOIN items i ON i.household_id = s.household_id AND i.gtin = s.gtin
  LEFT JOIN catalog c ON c.gtin = s.gtin
  LEFT JOIN kroger_products k ON k.product_id = COALESCE(s.product_id, c.kroger_id)
  ORDER BY ${order}`;

app.get("/list", async (c) => {
  const sent = await c.env.DB.prepare(
    listRows(`SELECT household_id, MIN(id) AS id, product_id, MAX(gtin) AS gtin, MAX(product_name) AS product_name, COUNT(*) AS count
      FROM scans WHERE household_id = ? AND status = 'added' AND bought_at IS NULL GROUP BY product_id`, "s.product_name", "name"),
  ).bind(household(c)).all<ListRow>();
  const elsewhere = await c.env.DB.prepare(
    listRows(`SELECT household_id, MIN(id) AS id, NULL AS product_id, gtin, MAX(product_name) AS product_name, COUNT(*) AS count, MIN(scanned_at) AS first
      FROM scans WHERE household_id = ? AND status = 'listed' AND bought_at IS NULL GROUP BY COALESCE(gtin, id)`,
      "COALESCE(i.name, s.product_name, c.name, s.gtin)", "s.first"),
  ).bind(household(c)).all<ListRow>();
  const store = await getStore(c.env, household(c));
  const stock = store ? await checkStock(c.env, store, sent.results.flatMap((r) => r.product_id ?? [])) : new Map();
  return page(c, "Shopping list", <List sent={sent.results} elsewhere={elsewhere.results} store={store} stock={stock} />, {
    lead: "What you've used up since your last order.",
  });
});

app.post("/list", async (c) => {
  const name = await text(c, "name");
  if (name) await addListEntry(c.env, household(c), name);
  // Back to where they were on the page. public/app.js gets the field ready for the next one.
  return c.redirect("/list?added#elsewhere", 303);
});

/** The time it was ticked off is what Undo looks for. */
const ticked = (c: Ctx, said: string, at: number, part = "") =>
  flash(c, { text: said, undo: { action: "/list/undo", fields: { at: String(at), part } } });

app.post("/list/bought", async (c) => {
  const now = Date.now();
  const { meta } = await c.env.DB.prepare(
    "UPDATE scans SET bought_at = ? WHERE household_id = ? AND status = 'added' AND bought_at IS NULL",
  ).bind(now, household(c)).run();
  if (meta.changes) ticked(c, "Ordered. The list starts fresh.", now);
  return c.redirect("/list", 303);
});

app.post("/list/undo", async (c) => {
  await c.env.DB.prepare("UPDATE scans SET bought_at = NULL WHERE household_id = ? AND bought_at = ? AND status IN ('added', 'listed')")
    .bind(household(c), Number(await text(c, "at")) || 0).run();
  return c.redirect((await text(c, "part")) === "elsewhere" ? "/list#elsewhere" : "/list", 303);
});

app.post("/list/:id/bought", async (c) => {
  const now = Date.now();
  const id = c.req.param("id");
  // Every scan of the same item shows as one line, so tick them off together.
  const { meta } = await c.env.DB.prepare(
    `UPDATE scans SET bought_at = ? WHERE household_id = ? AND status = 'listed' AND bought_at IS NULL
       AND (id = ? OR gtin = (SELECT gtin FROM scans WHERE household_id = ? AND id = ?))`,
  ).bind(now, household(c), id, household(c), id).run();
  if (meta.changes) ticked(c, "Got it.", now, "elsewhere");
  return c.redirect("/list#elsewhere", 303);
});

// ---- Saved items ----

const ITEM_ROWS = `
  SELECT i.gtin, COALESCE(i.name, c.name) AS name, c.source, i.name IS NULL AS database_named, i.buy_mode, i.details,
    c.kroger_id, c.brand AS database_brand, c.size AS database_size, k.size AS kroger_size, k.image_url AS kroger_picture,
    ${pictureOfItem("i")} AS image_url,
    CASE WHEN p.product_id IS NOT NULL THEN p.name WHEN c.kroger_id IS NOT NULL THEN c.name END AS product_name,
    CASE WHEN p.product_id IS NOT NULL THEN p.size WHEN c.kroger_id IS NOT NULL THEN c.size END AS product_size,
    COALESCE(p.product_id, c.kroger_id) AS product_id
  FROM items i
  LEFT JOIN catalog c ON c.gtin = i.gtin
  LEFT JOIN store_products p ON p.household_id = i.household_id AND p.gtin = i.gtin AND p.store = 'kroger'
  LEFT JOIN kroger_products k ON k.product_id = COALESCE(CASE WHEN i.buy_mode = 'kroger' THEN p.product_id END, c.kroger_id)
  WHERE i.household_id = ?`;

app.get("/items", async (c) => {
  const items = await c.env.DB.prepare(`${ITEM_ROWS} ORDER BY COALESCE(i.name, c.name) IS NULL, COALESCE(i.name, c.name) LIMIT 500`)
    .bind(household(c)).all<ItemRow>();
  return page(c, "Items", <Items items={items.results} />, { lead: "Everything you've scanned, and what gets bought when it runs out." });
});

app.get("/items/:gtin", async (c) => {
  const item = await c.env.DB.prepare(`${ITEM_ROWS} AND i.gtin = ?`)
    .bind(household(c), c.req.param("gtin")).first<ItemRow>();
  if (!item) return c.notFound();
  const query = c.req.query("q") ?? "";
  const store = await getStore(c.env, household(c));
  const buys = item.buy_mode === "kroger" ? item.product_id : null;
  return page(
    c,
    item.name ?? "Unnamed item",
    <EditItem
      item={item}
      stock={store && buys ? await checkStock(c.env, store, [buys]) : new Map()}
      picker={{ action: `/items/${item.gtin}/product`, button: "Choose", query, remembered: true, ...(await search(c, query, store, detailsOf(item))) }}
    />,
    { back: { href: "/items", label: "Items" } },
  );
});

/** The item's details with what was typed in, or null if that is what the page already said. */
function changedDetails(item: ItemRow, name: string, form: Record<string, unknown>): Reading | null {
  const before = detailsOf(item);
  const typed = cleanReading({ ...before, product: before.product || name || item.name, ...pick(form, ["variety", "size", "pack_count"]) });
  const same = (["variety", "size", "pack_count"] as const).every((k) => typed[k] === before[k]);
  return same ? null : typed;
}

const pick = (form: object, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(form).filter(([k, v]) => keys.includes(k) && typeof v === "string"));

app.get("/items/:gtin/photo", async (c) => {
  const row = await readPicture(c.env, household(c), c.req.param("gtin"));
  if (!row) return c.notFound();
  return c.body(fromHex(row.jpeg), 200, { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" });
});

app.post("/items/:gtin/photo", async (c) => {
  const gtin = c.req.param("gtin");
  const exists = await c.env.DB.prepare("SELECT 1 FROM items WHERE household_id = ? AND gtin = ?")
    .bind(household(c), gtin).first();
  if (!exists) return c.notFound();
  // The rest of the form is small.
  const tooBig = Number(c.req.header("Content-Length") ?? 0) > MAX_PHOTO + 10_000;
  const form = tooBig ? {} : await c.req.parseBody();
  const jpeg = form.photo instanceof File ? new Uint8Array(await form.photo.arrayBuffer()) : null;
  if (jpeg && isJpeg(jpeg) && !(await hasRoom(c.env, household(c), jpeg.length))) {
    flash(c, { text: "Your household's space for pictures is full. Remove some of your own pictures first.", bad: true });
  } else if (jpeg && isJpeg(jpeg)) {
    await savePicture(c.env, household(c), gtin, jpeg);
    flash(c, { text: "Picture saved." });
  } else {
    flash(c, { text: "That picture can't be used. Choose a JPEG smaller than 1 MB.", bad: true });
  }
  const scan = typeof form.scan === "string" && /^[0-9a-f]{32}$/.test(form.scan) ? form.scan : null;
  return c.redirect(scan ? `/scans/${scan}` : `/items/${gtin}`, 303);
});

app.post("/items/:gtin/photo/remove", async (c) => {
  await removePicture(c.env, household(c), c.req.param("gtin"));
  flash(c, { text: "Picture removed." });
  return c.redirect(`/items/${c.req.param("gtin")}`, 303);
});

app.post("/items/:gtin", async (c) => {
  const gtin = c.req.param("gtin");
  const item = await c.env.DB.prepare(`${ITEM_ROWS} AND i.gtin = ?`).bind(household(c), gtin).first<ItemRow>();
  if (!item) return c.notFound();
  const name = await text(c, "name");
  const details = changedDetails(item, name, await c.req.parseBody());
  const mode = (await text(c, "buy_mode")) === "list" ? "list" : "kroger";
  await c.env.DB.prepare(
    `UPDATE items SET name = COALESCE(NULLIF(?, ''), name), buy_mode = ?, details = COALESCE(?, details), updated_at = ?
     WHERE household_id = ? AND gtin = ?`,
  ).bind(name, mode, details && JSON.stringify(details), Date.now(), household(c), gtin).run();
  flash(c, { text: "Saved." });
  return c.redirect(`/items/${gtin}`, 303);
});

app.post("/items/:gtin/product", async (c) => {
  const gtin = c.req.param("gtin");
  const exists = await c.env.DB.prepare("SELECT 1 FROM items WHERE household_id = ? AND gtin = ?")
    .bind(household(c), gtin).first();
  if (!exists) return c.notFound();
  const product = await pickedProduct(c);
  if (product) {
    await setItemProduct(c.env, household(c), gtin, product);
    flash(c, { text: `From now on, this buys ${product.name}.` });
  }
  return c.redirect(`/items/${gtin}`, 303);
});

// ---- Settings ----

const NOTICES: Record<string, string> = {
  joined: "You've joined the household.",
  connected: "Kroger is connected.",
  "connect-failed": "Kroger didn't finish connecting. Please try again.",
  paired: "Your scanner is connected. Hold something up to try it.",
};

app.get("/settings", async (c) =>
  page(
    c,
    "Settings",
    <Settings
      scanners={await listScanners(c.env, household(c))}
      kroger={await krogerStatus(c.env, household(c))}
      store={await getStore(c.env, household(c))}
      ai={await loadAi(c.env, household(c))}
      members={await members(c.env, household(c))}
      me={c.var.user.id}
      clock={clock(c)}
    />,
    { notice: NOTICES[c.req.query("notice") ?? ""] },
  ),
);

const toSettings = { back: { href: "/settings", label: "Settings" } };

const photoReading = async (c: Ctx, error?: string) =>
  page(c, "Photo reading", <PhotoReading ai={await loadAi(c.env, household(c))} />, {
    ...toSettings, notice: error, lead: "When a barcode is unknown, an AI reads the package in the scanner's photo.",
  });

app.get("/settings/photos", (c) => photoReading(c));
app.post("/settings/photos", async (c) => {
  const first = await text(c, "first");
  const off = first === "off";
  await chooseReaders(await loadAi(c.env, household(c)), off ? [] : [first, await text(c, "backup")]);
  flash(c, { text: off ? "Saved. Photos are no longer read." : "Saved. The next photo uses this." });
  return c.redirect("/settings/photos", 303);
});
app.post("/settings/photos/claude", async (c) => {
  const { success } = await c.env.LIMIT_SEARCH.limit({ key: `ai-key:${household(c)}` });
  const error = success
    ? await saveClaudeKey(c.env, household(c), c.var.user.id, await text(c, "key", 400))
    : "That's a lot of tries. Try again in a minute.";
  if (error) return photoReading(c, error);
  flash(c, { text: "The key works. Now choose your models." });
  return c.redirect("/settings/photos", 303);
});
app.post("/settings/photos/claude/remove", async (c) => {
  await removeKey(c.env, household(c), "Claude");
  flash(c, { text: "Key removed." });
  return c.redirect("/settings/photos", 303);
});

app.get("/store", async (c) => {
  const zip = (c.req.query("zip") ?? "").trim();
  const valid = /^\d{5}$/.test(zip);
  const found = await limited<KrogerStore>(c, valid ? zip : "", () => findStores(c.env, zip));
  if (zip && !valid) found.error = "Enter a 5-digit ZIP code.";
  return page(
    c,
    "Your store",
    <StorePage store={await getStore(c.env, household(c))} zip={zip} {...found} />,
    { ...toSettings, lead: "This is what stock is checked against." },
  );
});
app.post("/store", async (c) => {
  const store: KrogerStore = { id: await text(c, "id"), name: await text(c, "name"), address: await text(c, "address") };
  if (!/^[0-9A-Z]{8}$/i.test(store.id) || !store.name) return c.redirect("/store", 303);
  await setStore(c.env, household(c), store);
  flash(c, { text: `Stock is now checked at ${store.name}.` });
  return c.redirect("/store", 303);
});
app.post("/store/fulfillment", async (c) => {
  const how = (await text(c, "how")) === "delivery" ? "delivery" : "pickup";
  await setFulfillment(c.env, household(c), how);
  flash(c, { text: `Saved. New items go into your cart for ${how}.` });
  return c.redirect("/store", 303);
});

app.get("/scanners/new", (c) => c.redirect("/settings"));
app.post("/scanners/new", async (c) => {
  if (!(await canAddScanner(c.env, household(c)))) {
    flash(c, { text: "You have as many scanners as a household can have. Remove one first.", bad: true });
    return c.redirect("/settings", 303);
  }
  return page(
    c,
    "Add a scanner",
    <PairingCode
      code={await createPairingCode(c.env, household(c))}
      minutes={PAIRING_MINUTES}
      scanners={(await listScanners(c.env, household(c))).length}
    />,
    { ...toSettings, lead: "Your phone shows the scanner a QR code, so there's nothing to type on the scanner." },
  );
});
app.get("/scanners/:id", async (c) => {
  const scanner = (await listScanners(c.env, household(c))).find((s) => s.id === c.req.param("id"));
  if (!scanner) return c.notFound();
  return page(c, scanner.name, <EditScanner scanner={scanner} clock={clock(c)} />, { ...toSettings, lead: scannerLead(scanner) });
});
app.post("/scanners/:id", async (c) => {
  await saveScanner(c.env, household(c), c.req.param("id"), await c.req.parseBody());
  flash(c, { text: "Saved. The scanner picks it up within 5 minutes." });
  return c.redirect(`/scanners/${c.req.param("id")}`, 303);
});
app.post("/scanners/:id/remove", async (c) => {
  await removeScanner(c.env, household(c), c.req.param("id"));
  flash(c, { text: "Scanner removed." });
  return c.redirect("/settings", 303);
});

app.post("/household/invite", async (c) =>
  page(
    c,
    "Invite someone",
    <InviteLink link={new URL(`/join/${await createInvite(c.env, c.var.user)}`, c.env.SITE_URL).href} />,
    { ...toSettings, lead: "Send this link to the person you want to add." },
  ),
);
app.post("/household/:id/remove", async (c) => {
  const id = c.req.param("id");
  const others = await members(c.env, household(c));
  if (others.length < 2 || !others.some((m) => m.id === id)) return c.redirect("/settings", 303);
  await removeMember(c.env, household(c), id);
  flash(c, { text: id === c.var.user.id ? "You've left. This is your own household now." : "Removed from your household." });
  return c.redirect("/settings", 303);
});

app.get("/join/:token", async (c) => {
  const invite = await findInvite(c.env, c.req.param("token"));
  if (!invite) return page(c, "Invite", <p class="empty">This invite has expired or was already used. Ask for a new one.</p>);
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
  page(c, "Delete account", <DeleteAccount last={(await members(c.env, household(c))).length === 1} />, toSettings),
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
    await finishSignIn(c.env, household(c), c.var.user.id, code);
  } catch (e) {
    console.error("Kroger sign-in failed", e instanceof Error ? e.message : e);
    return c.redirect("/settings?notice=connect-failed");
  }
  // During the first setup, go on to the next step.
  const settingUp = !(await listScanners(c.env, household(c))).length;
  return c.redirect(`${settingUp ? "/" : "/settings"}?notice=connected`);
});

app.post("/kroger/disconnect", async (c) => {
  await disconnect(c.env, household(c));
  flash(c, { text: "Kroger is disconnected." });
  return c.redirect("/settings", 303);
});

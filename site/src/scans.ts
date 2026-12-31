import { isStoreWeighed, parseBarcode } from "./barcode";
import { ASK_AGAIN_AFTER, askKroger, fillInName, fillInPicture } from "./catalog";
import { newId } from "./crypto";
import { DAY, MINUTE, type Env } from "./env";
import { addToCart, fillInProducts, krogerConfigured, KrogerUnavailable, type KrogerProduct } from "./kroger";
import { fullName, retryReadings, type Reading } from "./photo-reader";
import { keepScanPhoto } from "./pictures";
import type { Scanner } from "./scanners";
import { forgetOldStock, getStore } from "./stock";

// Every query on scans, items, store_products and scan_photos must filter by household_id.

export type ScanStatus =
  | "processing" | "queued" | "added" | "listed" | "repeat"
  | "needs_you" | "failed" | "check_cart" | "dismissed";

export interface Scan {
  household_id: string;
  id: string;
  gtin: string | null;
  raw_code: string | null;
  scanned_at: number;
  status: ScanStatus;
  detail: string | null;
  product_id: string | null;
  product_name: string | null;
  updated_at: number;
  bought_at: number | null;
}

export interface NewScan {
  id: string;
  code: string | null;
  ageMs: number;
  /** ID of a photo-only scan of the same item, sent before its barcode was finally read. */
  replaces?: string;
}

const HOUR = 60 * MINUTE;
/** Past this, a scan still marked "processing" was cut off part way. */
const STUCK_AFTER = 2 * MINUTE;

type Outcome = {
  status: ScanStatus;
  detail?: string | null;
  product?: { id: string; name: string };
};

async function finish(env: Env, household: string, id: string, o: Outcome): Promise<void> {
  await env.DB.prepare(
    `UPDATE scans SET status = ?, detail = ?, updated_at = ?,
       product_id = COALESCE(?, product_id), product_name = COALESCE(?, product_name)
     WHERE household_id = ? AND id = ?`,
  )
    .bind(o.status, o.detail ?? null, Date.now(), o.product?.id ?? null, o.product?.name ?? null, household, id)
    .run();
}

export const getScan = (env: Env, household: string, id: string) =>
  env.DB.prepare("SELECT * FROM scans WHERE household_id = ? AND id = ?").bind(household, id).first<Scan>();

/** Logs a scan and acts on it. Safe to call again with the same ID: it never adds twice. */
export async function receiveScan(env: Env, scanner: Scanner, input: NewScan): Promise<Scan> {
  const household = scanner.household_id;
  const now = Date.now();
  const scannedAt = now - input.ageMs;
  const gtin = input.code ? parseBarcode(input.code) : null;

  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO scans
       (household_id, id, scanner_id, gtin, raw_code, scanned_at, received_at, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'processing', ?)`,
  )
    .bind(household, input.id, scanner.id, gtin, input.code, scannedAt, now, now)
    .run();
  if (claim.meta.changes === 0) return (await getScan(env, household, input.id))!;

  const replaced = input.replaces
    ? await env.DB.prepare(
        `UPDATE scans SET status = 'dismissed', updated_at = ?
         WHERE household_id = ? AND id = ? AND gtin IS NULL AND status = 'needs_you'`,
      )
        .bind(now, household, input.replaces)
        .run()
    : null;

  let outcome: Outcome;
  if (!gtin) {
    outcome = {
      status: "needs_you",
      detail: input.code ? "That code is not a product barcode" : "No barcode could be read",
    };
  } else if (await isRepeat(env, scanner, input.id, gtin, scannedAt)) {
    outcome = { status: "repeat" };
  } else {
    outcome = await decide(env, household, gtin);
  }
  if (replaced?.meta.changes) {
    // Its photo shows the same item, so keep it if this barcode turns out to be unknown.
    if (outcome.status === "needs_you" && gtin) await movePhoto(env, household, input.replaces!, input.id);
    else await deletePhotos(env, household, [input.replaces!]);
  }
  await finish(env, household, input.id, outcome);
  return (await getScan(env, household, input.id))!;
}

const PHOTO_TABLES = ["scan_photos", "barcode_photos", "photo_readings"];

/** Keeps the photo of the front, and drops the one of the barcode, which has been read now. */
const movePhoto = (env: Env, household: string, from: string, to: string) =>
  env.DB.batch([
    ...["scan_photos", "photo_readings"].map((t) =>
      env.DB.prepare(`UPDATE ${t} SET scan_id = ? WHERE household_id = ? AND scan_id = ?`).bind(to, household, from)),
    env.DB.prepare("DELETE FROM barcode_photos WHERE household_id = ? AND scan_id = ?").bind(household, from),
  ]);

/**
 * Whether the scanner should ask the person to show the front of the package. Not if the barcode
 * has a name after all, or if an earlier scan of the same barcode has a photo waiting.
 */
export async function wantsPhoto(env: Env, scan: Scan): Promise<boolean> {
  if (scan.status !== "needs_you") return false;
  const known = await env.DB.prepare(
    `SELECT 1 FROM scan_photos p JOIN scans s ON s.household_id = p.household_id AND s.id = p.scan_id
     WHERE p.household_id = ?1 AND (s.id = ?2 OR (s.gtin = ?3 AND s.status = 'needs_you'))
     UNION ALL SELECT 1 FROM catalog WHERE gtin = ?3 AND name IS NOT NULL
     UNION ALL SELECT 1 FROM items WHERE household_id = ?1 AND gtin = ?3 AND name IS NOT NULL LIMIT 1`,
  )
    .bind(scan.household_id, scan.id, scan.gtin)
    .first();
  return known === null;
}

/**
 * The board enforces the cooldown. This is a backstop, for example after the board restarts.
 * It is 2 seconds shorter so that network delay cannot swallow a scan the board allowed.
 */
async function isRepeat(env: Env, scanner: Scanner, id: string, gtin: string, scannedAt: number): Promise<boolean> {
  const windowMs = Math.max(0, scanner.settings.cooldown_s - 2) * 1000;
  const earlier = await env.DB.prepare(
    `SELECT 1 FROM scans WHERE household_id = ? AND gtin = ? AND scanner_id = ? AND id <> ?
       AND status NOT IN ('repeat', 'dismissed', 'failed') AND scanned_at > ? AND scanned_at <= ?`,
  )
    .bind(scanner.household_id, gtin, scanner.id, id, scannedAt - windowMs, scannedAt)
    .first();
  return earlier !== null;
}

interface Known {
  buy_mode: "kroger" | "list";
  own_name: string | null;
  picked_id: string | null;
  picked_name: string | null;
  name: string | null;
  kroger_id: string | null;
  kroger_checked_at: number | null;
}

/** Works out what a barcode is and, only when that is certain, adds one to the cart. */
async function decide(env: Env, household: string, gtin: string): Promise<Outcome> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO items (household_id, gtin, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .bind(household, gtin, now, now),
    env.DB.prepare("INSERT OR IGNORE INTO catalog (gtin) VALUES (?)").bind(gtin),
  ]);
  const item = (await env.DB.prepare(
    `SELECT i.buy_mode, i.name AS own_name, p.product_id AS picked_id, p.name AS picked_name,
       c.name, c.kroger_id, c.kroger_checked_at
     FROM items i JOIN catalog c ON c.gtin = i.gtin
     LEFT JOIN store_products p ON p.household_id = i.household_id AND p.gtin = i.gtin AND p.store = 'kroger'
     WHERE i.household_id = ? AND i.gtin = ?`,
  )
    .bind(household, gtin)
    .first<Known>())!;

  if (item.buy_mode === "list") return { status: "listed" };
  if (item.picked_id) return add(env, household, { id: item.picked_id, name: item.picked_name ?? gtin });
  if (item.kroger_id) return add(env, household, { id: item.kroger_id, name: item.name ?? gtin });
  if (isStoreWeighed(gtin)) {
    return { status: "needs_you", detail: "Weighed in the store, so its barcode is not in any database" };
  }
  if (!krogerConfigured(env)) return { status: "needs_you", detail: "Kroger is not set up yet" };
  // Kroger already said no recently. Ask again after a week, in case it has been added since.
  if (item.kroger_checked_at && item.kroger_checked_at > now - ASK_AGAIN_AFTER) {
    return { status: "needs_you", detail: "Kroger does not know this barcode" };
  }

  let product: KrogerProduct | null;
  try {
    product = await askKroger(env, gtin);
  } catch (e) {
    if (e instanceof KrogerUnavailable) return { status: "queued", detail: e.message };
    throw e;
  }
  if (!product) return { status: "needs_you", detail: "Kroger does not know this barcode" };
  return add(env, household, product);
}

async function add(
  env: Env,
  household: string,
  product: { id: string; name: string },
  quantity = 1,
): Promise<Outcome> {
  const how = (await getStore(env, household))?.fulfillment ?? "pickup";
  return { ...(await addToCart(env, household, product.id, quantity, how)), product };
}

export interface Picked { id: string; name: string; size: string | null }

/** Remembers what this household wants to buy for a barcode. Other households are not affected. */
export async function setItemProduct(env: Env, household: string, gtin: string, p: Picked): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR REPLACE INTO store_products (household_id, gtin, store, product_id, name, size)
       VALUES (?, ?, 'kroger', ?, ?, ?)`,
    ).bind(household, gtin, p.id, p.name, p.size),
    env.DB.prepare("UPDATE items SET buy_mode = 'kroger', updated_at = ? WHERE household_id = ? AND gtin = ?")
      .bind(Date.now(), household, gtin),
  ]);
}

// ---- Things a person does on the site ----

/**
 * Takes scans that are in one of the given states, so that two taps cannot both act on them.
 * Returns the IDs that this call now owns.
 */
async function claim(
  env: Env,
  household: string,
  match: { id: string } | { gtin: string },
  from: ScanStatus[],
): Promise<string[]> {
  const [column, value] = "id" in match ? ["id", match.id] : ["gtin", match.gtin];
  const { results } = await env.DB.prepare(
    `UPDATE scans SET status = 'processing', updated_at = ?
     WHERE household_id = ? AND ${column} = ? AND status IN (${from.map(() => "?").join(",")}) RETURNING id`,
  )
    .bind(Date.now(), household, value, ...from)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

async function settle(env: Env, household: string, ids: string[], outcome: Outcome): Promise<void> {
  for (const id of ids) await finish(env, household, id, outcome);
  if (outcome.status === "added" || outcome.status === "listed") {
    for (const id of ids) await keepScanPhoto(env, household, id);
    await deletePhotos(env, household, ids);
  }
}

async function deletePhotos(env: Env, household: string, ids: string[]): Promise<void> {
  for (const id of ids) {
    await env.DB.batch(
      PHOTO_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE household_id = ? AND scan_id = ?`).bind(household, id)),
    );
  }
}

/** Every scan of the same barcode that is waiting is handled together. */
const claimWaiting = (env: Env, scan: Scan) =>
  claim(env, scan.household_id, scan.gtin ? { gtin: scan.gtin } : { id: scan.id }, ["needs_you"]);

/** Remembers the chosen product for this barcode and adds one for each waiting scan. */
export async function pickProduct(env: Env, scan: Scan, p: Picked) {
  const household = scan.household_id;
  if (scan.gtin) await setItemProduct(env, household, scan.gtin, p);
  const ids = await claimWaiting(env, scan);
  if (ids.length) await settle(env, household, ids, await add(env, household, p, ids.length));
}

/** Gives a scan the barcode that a person read off its picture, and then treats it like any other scan. */
export async function useBarcode(env: Env, scan: Scan, gtin: string) {
  const household = scan.household_id;
  if (scan.gtin) return;
  const ids = await claim(env, household, { id: scan.id }, ["needs_you"]);
  if (!ids.length) return;
  await env.DB.prepare("UPDATE scans SET gtin = ? WHERE household_id = ? AND id = ?").bind(gtin, household, scan.id).run();
  await settle(env, household, ids, await decide(env, household, gtin));
}

/** Saves what a person says an item is, so that the same barcode is known from now on. */
export async function describeItem(env: Env, scan: Scan, details: Reading) {
  if (!scan.gtin) return;
  await env.DB.prepare("UPDATE items SET name = ?, details = ?, updated_at = ? WHERE household_id = ? AND gtin = ?")
    .bind(fullName(details), JSON.stringify(details), Date.now(), scan.household_id, scan.gtin)
    .run();
}

/** Marks an item as bought somewhere other than Kroger, now and from now on. */
export async function putOnList(env: Env, scan: Scan, name: string) {
  const household = scan.household_id;
  if (scan.gtin) {
    await env.DB.prepare(
      "UPDATE items SET buy_mode = 'list', name = ?, updated_at = ? WHERE household_id = ? AND gtin = ?",
    )
      .bind(name, Date.now(), household, scan.gtin)
      .run();
  }
  const ids = await claimWaiting(env, scan);
  for (const id of ids) {
    await env.DB.prepare("UPDATE scans SET product_name = ? WHERE household_id = ? AND id = ?")
      .bind(name, household, id)
      .run();
  }
  await settle(env, household, ids, { status: "listed" });
}

/** Tries a scan again. For "check_cart" this can add a second one, so only a person may ask. */
export async function retryScan(env: Env, scan: Scan, from: ScanStatus[] = ["failed", "check_cart", "queued"]) {
  const household = scan.household_id;
  const ids = await claim(env, household, { id: scan.id }, from);
  if (!ids.length) return;
  const outcome: Outcome = scan.product_id
    ? await add(env, household, { id: scan.product_id, name: scan.product_name ?? scan.product_id })
    : scan.gtin
      ? await decide(env, household, scan.gtin)
      : { status: "needs_you" };
  await settle(env, household, ids, outcome);
}

export async function confirmInCart(env: Env, scan: Scan) {
  const ids = await claim(env, scan.household_id, { id: scan.id }, ["check_cart"]);
  await settle(env, scan.household_id, ids, { status: "added" });
}

const DISMISSIBLE: ScanStatus[] = ["needs_you", "failed", "check_cart", "queued"];

/** The photo stays for at least an hour, so that this can be undone. */
export async function dismissScan(env: Env, scan: Scan): Promise<boolean> {
  const done = await env.DB.prepare(
    `UPDATE scans SET status = 'dismissed', updated_at = ?
     WHERE household_id = ? AND id = ? AND status IN (${DISMISSIBLE.map(() => "?").join(",")})`,
  )
    .bind(Date.now(), scan.household_id, scan.id, ...DISMISSIBLE)
    .run();
  return done.meta.changes > 0;
}

export async function undoDismiss(env: Env, scan: Scan, was: string): Promise<void> {
  if (!DISMISSIBLE.some((s) => s === was)) return;
  await env.DB.prepare(
    `UPDATE scans SET status = ?, updated_at = ?
     WHERE household_id = ? AND id = ? AND status = 'dismissed' AND updated_at > ?`,
  )
    .bind(was, Date.now(), scan.household_id, scan.id, Date.now() - HOUR)
    .run();
}

export async function addListEntry(env: Env, household: string, name: string): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO scans (household_id, id, scanned_at, received_at, status, product_name, updated_at)
     VALUES (?, ?, ?, ?, 'listed', ?, ?)`,
  )
    .bind(household, newId(), now, now, name, now)
    .run();
}

// ---- Runs every 5 minutes, for all households ----

export const onTheHour = (event: ScheduledController) => new Date(event.scheduledTime).getUTCMinutes() === 0;

export async function runScheduled(env: Env, cleanUp = true): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    // The cart request may have gone out before the scan was cut off, so ask a person.
    env.DB.prepare(
      `UPDATE scans SET status = 'check_cart', detail = 'Interrupted while adding', updated_at = ?
       WHERE status = 'processing' AND updated_at < ?`,
    ).bind(now, now - STUCK_AFTER),
    env.DB.prepare(
      `UPDATE scans SET status = 'failed', detail = 'Kroger was unavailable for a day', updated_at = ?
       WHERE status = 'queued' AND received_at < ?`,
    ).bind(now, now - DAY),
  ]);

  // Longest untouched first, so one household's backlog cannot starve the others.
  const queued = await env.DB.prepare(
    "SELECT * FROM scans WHERE status = 'queued' ORDER BY updated_at LIMIT 10",
  ).all<Scan>();
  for (const scan of queued.results) {
    try {
      await retryScan(env, scan, ["queued"]);
    } catch (e) {
      console.error("retry failed", e);
    }
  }

  // INDEXED BY, because these are usually empty and any other plan reads whole tables.
  const nameless = await env.DB.prepare(
    `SELECT gtin FROM catalog c INDEXED BY catalog_nameless WHERE name IS NULL AND names_checked_at IS NULL
       AND EXISTS (SELECT 1 FROM scans s WHERE s.status = 'needs_you' AND s.gtin = c.gtin) LIMIT 3`,
  ).all<{ gtin: string }>();
  for (const { gtin } of nameless.results) await fillInName(env, gtin);

  // In random order, so that a few that can't be answered don't hold up the rest.
  const unseen = await env.DB.prepare(
    `SELECT gtin FROM catalog INDEXED BY catalog_unseen
     WHERE name IS NOT NULL AND image_url IS NULL AND pictures_checked_at IS NULL ORDER BY random() LIMIT 2`,
  ).all<{ gtin: string }>();
  for (const { gtin } of unseen.results) await fillInPicture(env, gtin);

  await retryReadings(env);
  if (cleanUp) await tidyUp(env, now);
}

/** Runs once an hour, because it reads whole tables. */
async function tidyUp(env: Env, now: number): Promise<void> {
  await env.DB.batch([
    ...["scan_photos", "barcode_photos"].flatMap((t) => [
      env.DB.prepare(`DELETE FROM ${t} WHERE created_at < ?`).bind(now - 30 * DAY),
      env.DB.prepare(
        `DELETE FROM ${t} WHERE created_at < ? AND EXISTS (SELECT 1 FROM scans s
           WHERE s.household_id = ${t}.household_id AND s.id = ${t}.scan_id
             AND s.status = 'dismissed' AND s.updated_at < ?)`,
      ).bind(now - HOUR, now - HOUR),
    ]),
    // A reading is of no use once its photo is gone.
    env.DB.prepare(
      `DELETE FROM photo_readings WHERE NOT EXISTS (SELECT 1 FROM scan_photos p
         WHERE p.household_id = photo_readings.household_id AND p.scan_id = photo_readings.scan_id)`,
    ),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM pairing_codes WHERE expires_at < ?").bind(now),
    forgetOldStock(env),
  ]);
  await fillInProducts(env);
}

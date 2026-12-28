import { isStoreWeighed, krogerId, parseBarcode } from "./barcode";
import type { Env } from "./env";
import { addToCart, findExact, krogerConfigured, KrogerUnavailable, type KrogerProduct } from "./kroger";
import { lookUpName } from "./names";
import { getSettings } from "./settings";

export type ScanStatus =
  | "processing" | "queued" | "added" | "listed" | "repeat"
  | "needs_you" | "failed" | "check_cart" | "dismissed";

export interface Scan {
  id: string;
  gtin: string | null;
  raw_code: string | null;
  scanned_at: number;
  status: ScanStatus;
  detail: string | null;
  product_id: string | null;
  product_name: string | null;
  updated_at: number;
}

export interface NewScan {
  id: string;
  code: string | null;
  ageMs: number;
  /** ID of a photo-only scan of the same item, sent before its barcode was finally read. */
  replaces?: string;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Past this, a scan still marked "processing" was cut off part way. */
const STUCK_AFTER = 2 * MINUTE;

type Outcome = {
  status: ScanStatus;
  detail?: string | null;
  product?: { id: string; name: string };
};

async function finish(env: Env, id: string, o: Outcome): Promise<void> {
  await env.DB.prepare(
    `UPDATE scans SET status = ?, detail = ?, updated_at = ?,
       product_id = COALESCE(?, product_id), product_name = COALESCE(?, product_name)
     WHERE id = ?`,
  )
    .bind(o.status, o.detail ?? null, Date.now(), o.product?.id ?? null, o.product?.name ?? null, id)
    .run();
}

export const getScan = (env: Env, id: string) =>
  env.DB.prepare("SELECT * FROM scans WHERE id = ?").bind(id).first<Scan>();

/** Logs a scan and acts on it. Safe to call again with the same ID: it never adds twice. */
export async function receiveScan(env: Env, input: NewScan): Promise<Scan> {
  const now = Date.now();
  const scannedAt = now - input.ageMs;
  const gtin = input.code ? parseBarcode(input.code) : null;

  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO scans (id, gtin, raw_code, scanned_at, received_at, status, updated_at)
     VALUES (?, ?, ?, ?, ?, 'processing', ?)`,
  )
    .bind(input.id, gtin, input.code, scannedAt, now, now)
    .run();
  if (claim.meta.changes === 0) return (await getScan(env, input.id))!;

  if (input.replaces) {
    await env.DB.prepare(
      "UPDATE scans SET status = 'dismissed', updated_at = ? WHERE id = ? AND gtin IS NULL AND status = 'needs_you'",
    )
      .bind(now, input.replaces)
      .run();
    await deletePhotos(env, [input.replaces]);
  }

  let outcome: Outcome;
  if (!gtin) {
    outcome = {
      status: "needs_you",
      detail: input.code ? "That code is not a product barcode" : "No barcode could be read",
    };
  } else if (await isRepeat(env, input.id, gtin, scannedAt)) {
    outcome = { status: "repeat" };
  } else {
    outcome = await decide(env, gtin);
  }
  await finish(env, input.id, outcome);
  return (await getScan(env, input.id))!;
}

/**
 * The board enforces the cooldown. This is a backstop, for example after the board restarts.
 * It is 2 seconds shorter so that network delay cannot swallow a scan the board allowed.
 */
async function isRepeat(env: Env, id: string, gtin: string, scannedAt: number): Promise<boolean> {
  const windowMs = Math.max(0, (await getSettings(env)).cooldown_s - 2) * 1000;
  const earlier = await env.DB.prepare(
    `SELECT 1 FROM scans WHERE gtin = ? AND id <> ? AND status NOT IN ('repeat', 'dismissed', 'failed')
       AND scanned_at > ? AND scanned_at <= ?`,
  )
    .bind(gtin, id, scannedAt - windowMs, scannedAt)
    .first();
  return earlier !== null;
}

interface ItemRow {
  buy_mode: "kroger" | "list";
  name: string | null;
  kroger_checked_at: number | null;
  product_id: string | null;
  product_name: string | null;
}

/** Works out what a barcode is and, only when that is certain, adds one to the cart. */
async function decide(env: Env, gtin: string): Promise<Outcome> {
  const now = Date.now();
  await env.DB.prepare("INSERT OR IGNORE INTO items (gtin, created_at, updated_at) VALUES (?, ?, ?)")
    .bind(gtin, now, now)
    .run();
  const item = (await env.DB.prepare(
    `SELECT i.buy_mode, i.name, i.kroger_checked_at, p.product_id, p.name AS product_name
     FROM items i LEFT JOIN store_products p ON p.gtin = i.gtin AND p.store = 'kroger'
     WHERE i.gtin = ?`,
  )
    .bind(gtin)
    .first<ItemRow>())!;

  if (item.buy_mode === "list") return { status: "listed" };
  if (item.product_id) {
    return add(env, { id: item.product_id, name: item.product_name ?? item.name ?? gtin });
  }
  if (isStoreWeighed(gtin)) {
    return { status: "needs_you", detail: "Weighed in the store, so its barcode is not in any database" };
  }
  if (!krogerConfigured(env)) return { status: "needs_you", detail: "Kroger is not set up yet" };
  // Kroger already said no recently. Ask again after a week, in case it has been added since.
  if (item.kroger_checked_at && item.kroger_checked_at > now - 7 * DAY) {
    return { status: "needs_you", detail: "Kroger does not know this barcode" };
  }

  let product: KrogerProduct | null;
  try {
    product = await findExact(env, krogerId(gtin));
  } catch (e) {
    if (e instanceof KrogerUnavailable) return { status: "queued", detail: e.message };
    throw e;
  }
  await env.DB.prepare("UPDATE items SET kroger_checked_at = ? WHERE gtin = ?").bind(now, gtin).run();
  if (!product) return { status: "needs_you", detail: "Kroger does not know this barcode" };

  await saveProduct(env, gtin, product, "exact");
  return add(env, product);
}

async function add(env: Env, product: { id: string; name: string }, quantity = 1): Promise<Outcome> {
  return { ...(await addToCart(env, product.id, quantity)), product };
}

async function saveProduct(
  env: Env,
  gtin: string,
  p: { id: string; name: string; brand?: string | null; size?: string | null; imageUrl?: string | null },
  chosenBy: "exact" | "user",
): Promise<void> {
  const now = Date.now();
  const statements = [
    env.DB.prepare(
      `INSERT OR REPLACE INTO store_products (gtin, store, product_id, name, size, chosen_by)
       VALUES (?, 'kroger', ?, ?, ?, ?)`,
    ).bind(gtin, p.id, p.name, p.size ?? null, chosenBy),
  ];
  if (chosenBy === "exact") {
    statements.push(
      env.DB.prepare(
        `UPDATE items SET name = COALESCE(name, ?), brand = ?, size = ?, image_url = ?,
           source = 'kroger', updated_at = ? WHERE gtin = ?`,
      ).bind(p.name, p.brand ?? null, p.size ?? null, p.imageUrl ?? null, now, gtin),
    );
  } else {
    statements.push(
      env.DB.prepare(
        "UPDATE items SET name = COALESCE(name, ?), buy_mode = 'kroger', updated_at = ? WHERE gtin = ?",
      ).bind(p.name, now, gtin),
    );
  }
  await env.DB.batch(statements);
}

/** Fills in a name from the backup databases. Runs after the board has had its answer. */
export async function fillInName(env: Env, gtin: string): Promise<void> {
  if (isStoreWeighed(gtin)) return;
  const item = await env.DB.prepare("SELECT name, names_checked_at FROM items WHERE gtin = ?")
    .bind(gtin)
    .first<{ name: string | null; names_checked_at: number | null }>();
  if (!item || item.name || item.names_checked_at) return;
  const { match, answered } = await lookUpName(gtin);
  if (match) {
    await env.DB.prepare(
      `UPDATE items SET name = ?, brand = ?, size = ?, image_url = ?, source = ?,
         names_checked_at = ?, updated_at = ? WHERE gtin = ? AND name IS NULL`,
    )
      .bind(match.name, match.brand, match.size, match.imageUrl, match.source, Date.now(), Date.now(), gtin)
      .run();
  } else if (answered) {
    await env.DB.prepare("UPDATE items SET names_checked_at = ? WHERE gtin = ?")
      .bind(Date.now(), gtin)
      .run();
  }
}

// ---- Things a person does on the site ----

/**
 * Takes scans that are in one of the given states, so that two taps cannot both act on them.
 * Returns the IDs that this call now owns.
 */
async function claim(env: Env, where: string, values: unknown[], from: ScanStatus[]): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `UPDATE scans SET status = 'processing', updated_at = ?
     WHERE ${where} AND status IN (${from.map(() => "?").join(",")}) RETURNING id`,
  )
    .bind(Date.now(), ...values, ...from)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

async function settle(env: Env, ids: string[], outcome: Outcome): Promise<void> {
  for (const id of ids) await finish(env, id, outcome);
  if (outcome.status === "added" || outcome.status === "listed") await deletePhotos(env, ids);
}

async function deletePhotos(env: Env, ids: string[]): Promise<void> {
  for (const id of ids) {
    await env.DB.prepare("DELETE FROM scan_photos WHERE scan_id = ?").bind(id).run();
  }
}

/** Every scan of the same barcode that is waiting is handled together. */
const waitingWith = (scan: Scan): [string, unknown[]] =>
  scan.gtin ? ["gtin = ?", [scan.gtin]] : ["id = ?", [scan.id]];

/** Remembers the chosen product for this barcode and adds one for each waiting scan. */
export async function pickProduct(env: Env, scan: Scan, p: { id: string; name: string; size: string | null }) {
  if (scan.gtin) await saveProduct(env, scan.gtin, p, "user");
  const ids = await claim(env, ...waitingWith(scan), ["needs_you"]);
  if (ids.length) await settle(env, ids, await add(env, p, ids.length));
}

/** Marks an item as bought somewhere other than Kroger, now and from now on. */
export async function putOnList(env: Env, scan: Scan, name: string) {
  if (scan.gtin) {
    await env.DB.prepare("UPDATE items SET buy_mode = 'list', name = ?, updated_at = ? WHERE gtin = ?")
      .bind(name, Date.now(), scan.gtin)
      .run();
  }
  const ids = await claim(env, ...waitingWith(scan), ["needs_you"]);
  for (const id of ids) {
    await env.DB.prepare("UPDATE scans SET product_name = ? WHERE id = ?").bind(name, id).run();
  }
  await settle(env, ids, { status: "listed" });
}

/** Tries a scan again. For "check_cart" this can add a second one, so only a person may ask. */
export async function retryScan(env: Env, scan: Scan) {
  const ids = await claim(env, "id = ?", [scan.id], ["failed", "check_cart", "queued"]);
  if (!ids.length) return;
  await settle(
    env,
    ids,
    scan.product_id
      ? await add(env, { id: scan.product_id, name: scan.product_name ?? scan.product_id })
      : scan.gtin
        ? await decide(env, scan.gtin)
        : { status: "needs_you" },
  );
}

export async function confirmInCart(env: Env, scan: Scan) {
  await settle(env, await claim(env, "id = ?", [scan.id], ["check_cart"]), { status: "added" });
}

export async function dismissScan(env: Env, scan: Scan) {
  const ids = await claim(env, "id = ?", [scan.id], ["needs_you", "failed", "check_cart", "queued", "listed"]);
  await settle(env, ids, { status: "dismissed" });
  await deletePhotos(env, ids);
}

// ---- Runs every 15 minutes ----

export async function runScheduled(env: Env): Promise<void> {
  const now = Date.now();
  // The cart request may have gone out before the scan was cut off, so ask a person.
  await env.DB.prepare(
    `UPDATE scans SET status = 'check_cart', detail = 'Interrupted while adding', updated_at = ?
     WHERE status = 'processing' AND updated_at < ?`,
  )
    .bind(now, now - STUCK_AFTER)
    .run();
  await env.DB.prepare(
    `UPDATE scans SET status = 'failed', detail = 'Kroger was unavailable for a day', updated_at = ?
     WHERE status = 'queued' AND received_at < ?`,
  )
    .bind(now, now - DAY)
    .run();

  const queued = await env.DB.prepare(
    "SELECT * FROM scans WHERE status = 'queued' ORDER BY scanned_at LIMIT 5",
  ).all<Scan>();
  for (const scan of queued.results) await retryScan(env, scan);

  const nameless = await env.DB.prepare(
    `SELECT DISTINCT i.gtin FROM items i JOIN scans s ON s.gtin = i.gtin
     WHERE s.status = 'needs_you' AND i.name IS NULL AND i.names_checked_at IS NULL LIMIT 3`,
  ).all<{ gtin: string }>();
  for (const { gtin } of nameless.results) await fillInName(env, gtin);
}

// ---- Saved items and the shopping list ----

export async function setItemProduct(env: Env, gtin: string, p: { id: string; name: string; size: string | null }) {
  await saveProduct(env, gtin, p, "user");
}

export async function addListEntry(env: Env, name: string): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO scans (id, scanned_at, received_at, status, product_name, updated_at)
     VALUES (?, ?, ?, 'listed', ?, ?)`,
  )
    .bind(crypto.randomUUID().replaceAll("-", ""), now, now, name, now)
    .run();
}

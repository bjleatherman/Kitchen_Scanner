import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { fillInName, fillInPicture } from "./catalog";
import type { Env } from "./env";
import { toHex } from "./jpeg";
import { queueReading, readPhoto } from "./photo-reader";
import { hasRoom, isJpeg, MAX_PHOTO } from "./pictures";
import { getScan, receiveScan, wantsPhoto, type Scan, type ScanStatus } from "./scans";
import { findByToken, noteSeen, pair, type Scanner } from "./scanners";
import { warmStock } from "./stock";

// What the board and the site say to each other. Documented in docs/device-api.md.

type DeviceResult = "added" | "repeat" | "needs_you" | "queued" | "failed";

const RESULT: Record<Exclude<ScanStatus, "processing">, DeviceResult> = {
  added: "added",
  listed: "added",
  repeat: "repeat",
  dismissed: "repeat",
  needs_you: "needs_you",
  check_cart: "needs_you",
  queued: "queued",
  failed: "failed",
};

/** How long the scanner waits to hear whether another database knows the barcode. */
const NAME_WAIT_MS = 2000;
const SCAN_ID = /^[0-9a-f]{32}$/;

type Device = { Bindings: Env; Variables: { scanner: Scanner } };

export const deviceApi = new Hono<Device>();

deviceApi.use(bodyLimit({ maxSize: MAX_PHOTO, onError: (c) => c.json({ error: "too large" }, 413) }));

// The only request a scanner can make before it has a token.
deviceApi.post("/pair", async (c) => {
  const { success } = await c.env.LIMIT_ENTRY.limit({ key: `pair:${c.req.header("CF-Connecting-IP") ?? "local"}` });
  if (!success) return c.json({ error: "too many tries" }, 429);
  const body = await c.req.json<{ code?: unknown } | null>().catch(() => null);
  const token = typeof body?.code === "string" && body.code.length < 40 ? await pair(c.env, body.code) : null;
  return token ? c.json({ token }) : c.json({ error: "that code is wrong or has expired" }, 400);
});

// A scanner's token decides which household everything below belongs to.
deviceApi.use(async (c, next) => {
  const token = c.req.header("Authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  const scanner = token ? await findByToken(c.env, token) : null;
  if (!scanner) return c.json({ error: "unauthorized" }, 401);
  c.set("scanner", scanner);
  const { success } = await c.env.LIMIT_SCANS.limit({ key: scanner.id });
  if (!success) return c.json({ error: "slow down" }, 429);
  // A check-in notes it itself.
  if (!c.req.path.endsWith("/check-in")) c.executionCtx.waitUntil(noteSeen(c.env, scanner).catch((e) => console.error("could not note a scanner", e)));
  return next();
});

deviceApi.post("/scans", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const { scan_id: id, code = null, age_ms: age, replaces } = body ?? {};
  if (
    typeof id !== "string" || !SCAN_ID.test(id) ||
    (code !== null && (typeof code !== "string" || code.length > 512)) ||
    typeof age !== "number" || !(age >= 0 && age <= 30 * 86_400_000) ||
    (replaces !== undefined && (typeof replaces !== "string" || !SCAN_ID.test(replaces)))
  ) {
    return c.json({ error: "bad request" }, 400);
  }

  // Keep going even if the board hangs up, so an add is never cut off half way.
  const work = receiveScan(c.env, c.var.scanner, { id, code, ageMs: age, replaces });
  c.executionCtx.waitUntil(work.catch(() => {}));
  const scan = await work;

  if (scan.status === "processing") {
    c.header("Retry-After", "10");
    return c.json({ error: "still working on it" }, 503);
  }
  if (scan.status === "needs_you" && scan.gtin) {
    const named = fillInName(c.env, scan.gtin).catch((e) => console.error("name lookup failed", e));
    c.executionCtx.waitUntil(
      named.then(() => fillInPicture(c.env, scan.gtin!)).catch((e) => console.error("picture lookup failed", e)),
    );
    await Promise.race([named, new Promise((done) => setTimeout(done, NAME_WAIT_MS))]);
  }
  // After the answer, so that it never slows the scanner down.
  if (scan.status === "added") {
    c.executionCtx.waitUntil(warmStock(c.env, scan.household_id, scan.product_id));
  }
  return c.json({
    scan_id: scan.id,
    result: RESULT[scan.status],
    name: scan.product_name,
    want_photo: await wantsPhoto(c.env, scan),
  });
});

/** Saves a scan's photo. Returns the scan, or the answer to give when there is nothing to save. */
async function savePhoto(c: Context<Device>, table: "scan_photos" | "barcode_photos"): Promise<Scan | Response> {
  const length = Number(c.req.header("Content-Length"));
  if (!length || length > MAX_PHOTO) return c.json({ error: "photo too large" }, 413);
  const scan = await getScan(c.env, c.var.scanner.household_id, c.req.param("id")!);
  if (!scan) return c.json({ error: "no such scan" }, 404);
  // Already dealt with, so the photo is no longer needed. The board can drop it.
  if (scan.status !== "needs_you") return c.body(null, 204);

  const jpeg = new Uint8Array(await c.req.arrayBuffer());
  if (!isJpeg(jpeg)) {
    return c.json({ error: "not a JPEG" }, 400);
  }
  if (!(await hasRoom(c.env, scan.household_id, jpeg.length))) return c.json({ error: "no room for more photos" }, 413);
  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO ${table} (household_id, scan_id, jpeg, created_at) VALUES (?, ?, unhex(?), ?)`,
  )
    .bind(scan.household_id, scan.id, toHex(jpeg), Date.now())
    .run();
  return scan;
}

// Comes before the photo of the front, whose arrival starts the reading of both.
deviceApi.put("/scans/:id/barcode-photo", async (c) => {
  const saved = await savePhoto(c, "barcode_photos");
  return saved instanceof Response ? saved : c.body(null, 204);
});

deviceApi.put("/scans/:id/photo", async (c) => {
  const saved = await savePhoto(c, "scan_photos");
  if (saved instanceof Response) return saved;
  if (await queueReading(c.env, saved.household_id, saved.id)) {
    c.executionCtx.waitUntil(readPhoto(c.env, saved.household_id, saved.id));
  }
  return c.body(null, 204);
});

deviceApi.post("/check-in", async (c) => {
  const b = (await c.req.json<Record<string, unknown> | null>().catch(() => null)) ?? {};
  const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  await c.env.DB.prepare("UPDATE scanners SET last_seen = ?, firmware = ?, rssi = ?, queue_length = ? WHERE id = ?")
    .bind(
      Date.now(),
      typeof b.firmware === "string" ? b.firmware.slice(0, 40) : null,
      int(b.rssi),
      int(b.queue_length),
      c.var.scanner.id,
    )
    .run();
  return c.json(c.var.scanner.settings);
});

import { Hono } from "hono";
import type { Env } from "./env";
import { requireDevice } from "./login";
import { fillInName, getScan, receiveScan, type ScanStatus } from "./scans";
import { getSettings } from "./settings";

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

const MAX_PHOTO = 1_000_000;
const SCAN_ID = /^[0-9a-f]{32}$/;

export const deviceApi = new Hono<{ Bindings: Env }>();
deviceApi.use(requireDevice);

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
  const work = receiveScan(c.env, { id, code, ageMs: age, replaces });
  c.executionCtx.waitUntil(work.catch(() => {}));
  const scan = await work;

  if (scan.status === "processing") {
    c.header("Retry-After", "10");
    return c.json({ error: "still working on it" }, 503);
  }
  if (scan.status === "needs_you" && scan.gtin) {
    c.executionCtx.waitUntil(fillInName(c.env, scan.gtin));
  }
  return c.json({
    scan_id: scan.id,
    result: RESULT[scan.status],
    name: scan.product_name,
    want_photo: scan.status === "needs_you",
  });
});

deviceApi.put("/scans/:id/photo", async (c) => {
  const length = Number(c.req.header("Content-Length"));
  if (!length || length > MAX_PHOTO) return c.json({ error: "photo too large" }, 413);
  const scan = await getScan(c.env, c.req.param("id"));
  if (!scan) return c.json({ error: "no such scan" }, 404);
  // Already dealt with, so the photo is no longer needed. The board can drop it.
  if (scan.status !== "needs_you") return c.body(null, 204);

  const jpeg = new Uint8Array(await c.req.arrayBuffer());
  if (jpeg.length > MAX_PHOTO || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    return c.json({ error: "not a JPEG" }, 400);
  }
  await c.env.DB.prepare("INSERT OR REPLACE INTO scan_photos (scan_id, jpeg) VALUES (?, ?)")
    .bind(scan.id, jpeg)
    .run();
  return c.body(null, 204);
});

deviceApi.post("/check-in", async (c) => {
  const b = (await c.req.json<Record<string, unknown> | null>().catch(() => null)) ?? {};
  const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO device_status (id, last_seen, firmware, rssi, queue_length, uptime_s)
     VALUES (1, ?, ?, ?, ?, ?)`,
  )
    .bind(
      Date.now(),
      typeof b.firmware === "string" ? b.firmware.slice(0, 40) : null,
      int(b.rssi),
      int(b.queue_length),
      int(b.uptime_s),
    )
    .run();
  return c.json(await getSettings(c.env));
});

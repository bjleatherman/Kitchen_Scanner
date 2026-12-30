import type { Env } from "./env";
import { toHex } from "./jpeg";

// Which picture to show for an item: Kroger's, then the household's own, then a backup database's.
// Own pictures are private, so every query on item_photos must filter by household_id.

export const MAX_PHOTO = 1_000_000;

export const isJpeg = (b: Uint8Array) => b.length <= MAX_PHOTO && b[0] === 0xff && b[1] === 0xd8;

/** What one household's pictures may take up together. The whole database holds 500 MB on Cloudflare's free plan. */
export const MAX_STORED = 50_000_000;

/** Whether a household can keep another picture of this size. */
export async function hasRoom(env: Env, household: string, bytes: number, limit = MAX_STORED): Promise<boolean> {
  const used = await env.DB.prepare(
    `SELECT COALESCE(SUM(n), 0) AS n FROM (${["scan_photos", "barcode_photos", "item_photos"]
      .map((t) => `SELECT SUM(LENGTH(jpeg)) AS n FROM ${t} WHERE household_id = ?1`).join(" UNION ALL ")})`,
  ).bind(household).first<number>("n");
  return (used ?? 0) + bytes <= limit;
}

/** Needs `c` (catalog) and `k` (kroger_products). `t` is the table with household_id and gtin. */
export const pictureOfItem = (t: string) => `COALESCE(k.image_url,
  (SELECT '/items/' || o.gtin || '/photo?v=' || o.created_at FROM item_photos o
     WHERE o.household_id = ${t}.household_id AND o.gtin = ${t}.gtin),
  c.image_url)`;

export const savePicture = (env: Env, household: string, gtin: string, jpeg: Uint8Array) =>
  env.DB.prepare("INSERT OR REPLACE INTO item_photos (household_id, gtin, jpeg, created_at) VALUES (?, ?, unhex(?), ?)")
    .bind(household, gtin, toHex(jpeg), Date.now())
    .run();

export const readPicture = (env: Env, household: string, gtin: string) =>
  env.DB.prepare("SELECT hex(jpeg) AS jpeg FROM item_photos WHERE household_id = ? AND gtin = ?")
    .bind(household, gtin)
    .first<{ jpeg: string }>();

export const removePicture = (env: Env, household: string, gtin: string) =>
  env.DB.prepare("DELETE FROM item_photos WHERE household_id = ? AND gtin = ?").bind(household, gtin).run();

/** Keeps the scanner's photo of the front as the item's picture, if there is no other. */
export const keepScanPhoto = (env: Env, household: string, scan: string) =>
  env.DB.prepare(
    `INSERT OR IGNORE INTO item_photos (household_id, gtin, jpeg, created_at)
     SELECT s.household_id, s.gtin, p.jpeg, p.created_at
     FROM scans s
     JOIN scan_photos p ON p.household_id = s.household_id AND p.scan_id = s.id
     JOIN items i ON i.household_id = s.household_id AND i.gtin = s.gtin
     LEFT JOIN catalog c ON c.gtin = s.gtin
     LEFT JOIN kroger_products k ON k.product_id = COALESCE(s.product_id, c.kroger_id)
     WHERE s.household_id = ? AND s.id = ? AND c.image_url IS NULL AND k.image_url IS NULL`,
  )
    .bind(household, scan)
    .run();

import { isStoreWeighed, krogerId } from "./barcode";
import { DAY, type Env } from "./env";
import { findExact, krogerConfigured, type KrogerProduct } from "./kroger";
import { firstWorking, lookUpName } from "./names";

// What outside databases say about a barcode. Shared by every household, and never adds to a cart.

/** Kroger may have added a product since it last said no. */
export const ASK_AGAIN_AFTER = 7 * DAY;

/** Asks Kroger for exactly this barcode, and remembers the answer. */
export async function askKroger(env: Env, gtin: string): Promise<KrogerProduct | null> {
  const product = await findExact(env, krogerId(gtin));
  if (!product) {
    await env.DB.prepare("UPDATE catalog SET kroger_checked_at = ? WHERE gtin = ?").bind(Date.now(), gtin).run();
    return null;
  }
  await env.DB.prepare(
    `UPDATE catalog SET kroger_id = ?, name = ?, brand = ?, size = ?, image_url = ?, source = 'kroger',
       kroger_checked_at = ? WHERE gtin = ?`,
  )
    .bind(product.id, product.name, product.brand, product.size, product.imageUrl, Date.now(), gtin)
    .run();
  return product;
}

/** Fills in a name from the backup databases. Runs after the board has had its answer. */
export async function fillInName(env: Env, gtin: string): Promise<void> {
  const item = await env.DB.prepare("SELECT name, names_checked_at FROM catalog WHERE gtin = ?")
    .bind(gtin)
    .first<{ name: string | null; names_checked_at: number | null }>();
  if (!item || item.name || item.names_checked_at) return;
  // No database has those that a store weighed. Noted as answered, so that the 5-minute job leaves it alone.
  const { match, answered } = isStoreWeighed(gtin) ? { match: null, answered: true } : await lookUpName(gtin);
  if (match) {
    await env.DB.prepare(
      `UPDATE catalog SET name = ?, brand = ?, size = ?, image_url = ?, pictures = ?, source = ?, names_checked_at = ?
       WHERE gtin = ? AND name IS NULL`,
    )
      .bind(match.name, match.brand, match.size, match.imageUrl, match.pictures.length ? JSON.stringify(match.pictures) : null, match.source, Date.now(), gtin)
      .run();
  } else if (answered) {
    await env.DB.prepare("UPDATE catalog SET names_checked_at = ? WHERE gtin = ?")
      .bind(Date.now(), gtin)
      .run();
  }
}

/** Finds a picture for a barcode that has a name but no picture yet. Slower, so it comes after the name. */
export async function fillInPicture(env: Env, gtin: string): Promise<void> {
  const item = await env.DB.prepare(
    "SELECT source, pictures FROM catalog WHERE gtin = ? AND name IS NOT NULL AND image_url IS NULL AND pictures_checked_at IS NULL",
  )
    .bind(gtin)
    .first<{ source: string | null; pictures: string | null }>();
  if (!item) return;
  let picture = await firstWorking(item.pictures ? (JSON.parse(item.pictures) as string[]) : []);
  let answered = true;
  if (!picture) {
    const other = await lookUpName(gtin, "picture", item.source);
    answered = other.answered;
    picture = other.match && (other.match.imageUrl ?? (await firstWorking(other.match.pictures)));
  }
  await env.DB.prepare("UPDATE catalog SET image_url = ?, pictures_checked_at = ? WHERE gtin = ? AND image_url IS NULL")
    .bind(picture, picture || answered ? Date.now() : null, gtin)
    .run();
}

/** Finds out what a barcode is, so that a person can check a number that may have been misread. */
export async function lookUp(env: Env, gtin: string): Promise<void> {
  await env.DB.prepare("INSERT OR IGNORE INTO catalog (gtin) VALUES (?)").bind(gtin).run();
  const known = await env.DB.prepare("SELECT kroger_id, kroger_checked_at FROM catalog WHERE gtin = ?")
    .bind(gtin).first<{ kroger_id: string | null; kroger_checked_at: number | null }>();
  const asked = known?.kroger_checked_at && known.kroger_checked_at > Date.now() - ASK_AGAIN_AFTER;
  if (krogerConfigured(env) && !known?.kroger_id && !asked && !isStoreWeighed(gtin) && (await askKroger(env, gtin))) return;
  await fillInName(env, gtin);
  await fillInPicture(env, gtin);
}

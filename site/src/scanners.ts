import { newId, newToken, sha256 } from "./crypto";
import { MINUTE, type Env } from "./env";

export const PHOTO_STARTS = ["auto", "shake", "hold", "button"] as const;
export type PhotoStart = (typeof PHOTO_STARTS)[number];

/** Sent to the board with every check-in, so changes apply without reflashing. */
export interface ScannerSettings {
  /** Ignore the same barcode for this long. */
  cooldown_s: number;
  /** An item counts as shown to the scanner when it is closer than this. */
  present_mm: number;
  /** What starts a photo when no barcode can be read. The scanner's button does in every case. */
  photo_start: PhotoStart;
  /** For "auto" and "hold": how long the item is held up first. */
  photo_after_ms: number;
  /** How long a person has to turn an unknown item around before its photo is taken. */
  turn_ms: number;
  sound: boolean;
}

const DEFAULTS: ScannerSettings = { cooldown_s: 10, present_mm: 120, photo_start: "auto", photo_after_ms: 2000, turn_ms: 5000, sound: true };

const LIMITS = {
  cooldown_s: [1, 120],
  present_mm: [40, 400],
  photo_after_ms: [500, 10000],
  turn_ms: [2000, 15000],
} as const;

export interface Scanner {
  id: string;
  household_id: string;
  name: string;
  settings: ScannerSettings;
  last_seen: number | null;
  firmware: string | null;
  rssi: number | null;
  queue_length: number | null;
}

/** Scanners check in every 5 minutes, so this allows for one missed check-in. */
export const ONLINE_FOR = 12 * MINUTE;
export const isOnline = (s: Scanner) => s.last_seen !== null && Date.now() - s.last_seen < ONLINE_FOR;

/** Any request shows that a scanner is online, not just a check-in. */
export async function noteSeen(env: Env, s: Scanner) {
  const now = Date.now();
  if (s.last_seen !== null && now - s.last_seen < MINUTE) return;
  await env.DB.prepare("UPDATE scanners SET last_seen = ? WHERE id = ?").bind(now, s.id).run();
}

const COLUMNS = "id, household_id, name, settings, last_seen, firmware, rssi, queue_length";
type Row = Omit<Scanner, "settings"> & { settings: string };
const fromRow = (r: Row): Scanner => ({
  ...r,
  settings: { ...DEFAULTS, ...(JSON.parse(r.settings) as Partial<ScannerSettings>) },
});

export async function listScanners(env: Env, household: string): Promise<Scanner[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM scanners WHERE household_id = ? ORDER BY created_at`,
  )
    .bind(household)
    .all<Row>();
  return results.map(fromRow);
}

export async function findByToken(env: Env, token: string): Promise<Scanner | null> {
  const row = await env.DB.prepare(`SELECT ${COLUMNS} FROM scanners WHERE token_hash = ?`)
    .bind(await sha256(token))
    .first<Row>();
  return row && fromRow(row);
}

export async function saveScanner(env: Env, household: string, id: string, form: Record<string, unknown>) {
  const number = (key: keyof typeof LIMITS) => {
    const n = Number(form[key]);
    const [min, max] = LIMITS[key];
    return form[key] && Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : DEFAULTS[key];
  };
  const settings: ScannerSettings = {
    cooldown_s: number("cooldown_s"),
    present_mm: number("present_mm"),
    photo_start: PHOTO_STARTS.find((p) => p === form.photo_start) ?? DEFAULTS.photo_start,
    photo_after_ms: number("photo_after_ms"),
    turn_ms: number("turn_ms"),
    sound: form.sound === "on",
  };
  const name = typeof form.name === "string" ? form.name.trim().slice(0, 60) : "";
  await env.DB.prepare(
    "UPDATE scanners SET name = COALESCE(NULLIF(?, ''), name), settings = ? WHERE household_id = ? AND id = ?",
  )
    .bind(name, JSON.stringify(settings), household, id)
    .run();
}

/** Its token stops working at once. */
export const removeScanner = (env: Env, household: string, id: string) =>
  env.DB.prepare("DELETE FROM scanners WHERE household_id = ? AND id = ?").bind(household, id).run();

// ---- Pairing: the site shows a code, and the new scanner trades it for its own token ----

export const PAIRING_MINUTES = 15;
// No 0, O, 1, I or L, which are easy to mix up when typing.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** Each scanner has its own rate limit, so this also limits what a household can send. */
const MAX_SCANNERS = 10;

export async function canAddScanner(env: Env, household: string): Promise<boolean> {
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM scanners WHERE household_id = ?").bind(household).first<number>("n");
  return (n ?? 0) < MAX_SCANNERS;
}

const tidy = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** An 8-character code, shown as ABCD-EFGH. */
export async function createPairingCode(env: Env, household: string): Promise<string> {
  let code = "";
  while (code.length < 8) {
    const [b] = crypto.getRandomValues(new Uint8Array(1));
    // Throw away the uneven top end, so that every character is equally likely.
    if (b! < 248) code += ALPHABET[b! % 31];
  }
  await env.DB.prepare("INSERT INTO pairing_codes (code_hash, household_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(code), household, Date.now() + PAIRING_MINUTES * MINUTE)
    .run();
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Returns the new scanner's token, or null if the code is wrong, used or expired. */
export async function pair(env: Env, code: string): Promise<string | null> {
  const used = await env.DB.prepare(
    "DELETE FROM pairing_codes WHERE code_hash = ? AND expires_at > ? RETURNING household_id",
  )
    .bind(await sha256(tidy(code)), Date.now())
    .first<{ household_id: string }>();
  if (!used || !(await canAddScanner(env, used.household_id))) return null;
  const token = newToken();
  await env.DB.prepare("INSERT INTO scanners (id, household_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(newId(), used.household_id, "Kitchen scanner", await sha256(token), Date.now())
    .run();
  return token;
}

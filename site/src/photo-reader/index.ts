import { parseBarcode } from "../barcode";
import { lookUp } from "../catalog";
import { DAY, MINUTE, type Env } from "../env";
import { fromHex } from "../jpeg";
import { claudeKeyProblem } from "./claude";
import { MODELS } from "./models";
import { loadAi, noteProblem, type Ai } from "./settings";
import { parseAnswer, PROMPT_VERSION, sawProduct, type Reading } from "./prompt";

export { fullName, searchWords, sawProduct, cleanReading, type Reading } from "./prompt";
export { MODELS } from "./models";
export { chooseReaders, isReady, loadAi, removeKey, saveClaudeKey, type Ai } from "./settings";

/** A photo's request may only run on for 30 seconds after the scanner has its answer. */
const ALL_TRIES_MS = 27_000;
const ONE_TRY_MS = 18_000;
const LOOKUP_MS = 4000;
const MAX_TRIES = 3;
/** Past this, a reading still marked "waiting" was cut off or failed, so it is tried again. */
const RETRY_AFTER = 2 * MINUTE;
/** Per household. Keeps one from using up the allowance that all of them share. */
const MAX_A_DAY = 60;

export interface Read { reading: Reading; ms: number; dollars: number }

/** Asks one model about a package: a photo of its front, and maybe one of its barcode. Throws if it gives no usable answer in time. */
export async function readWith(ai: Ai, name: string, jpegs: Uint8Array[], timeoutMs = ONE_TRY_MS): Promise<Read> {
  const model = MODELS[name]!;
  const start = Date.now();
  const signal = AbortSignal.timeout(timeoutMs);
  const timeout = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error(`No answer within ${Math.round(timeoutMs / 1000)} seconds`))));
  const answer = await Promise.race([model.ask(ai, model.id, jpegs, signal), timeout]);
  // Shows up in Cloudflare's logs, to see what photos really use.
  console.log(`${name}: ${jpegs.length} photos, ${answer.tokensIn} tokens in, ${answer.tokensOut} out`);
  return {
    reading: parseAnswer(answer.text),
    ms: Date.now() - start,
    dollars: (answer.tokensIn * model.price.in + answer.tokensOut * model.price.out) / 1e6,
  };
}

/**
 * Whether a photo is still being read. A failed or cut-off try is "stuck", so that a person can act
 * on it, even though the 5-minute job will try again. For queries that call photo_readings p.
 */
export const READING_STATE = `CASE WHEN p.state = 'waiting' AND (p.problem IS NOT NULL OR p.updated_at < unixepoch() * 1000 - ${MINUTE})
    THEN 'stuck' ELSE p.state END`;

/** Why a model failed, in words for a person. */
export function explain(e: unknown): string {
  const said = e instanceof Error ? e.message : String(e);
  if (/\b4006\b|free allocation/i.test(said)) return "Cloudflare's free AI allowance for today is used up. It starts again at midnight UTC.";
  if (/\b3040\b|capacity/i.test(said)) return "Cloudflare's AI is too busy right now.";
  return claudeKeyProblem(e) ?? said.slice(0, 300);
}

/** Goes down the chosen models until one sees a product. If every one of them failed, says why. */
async function readWithChosen(ai: Ai, jpegs: Uint8Array[]): Promise<{ reading: Reading; reader: string } | { problem: string }> {
  const end = Date.now() + ALL_TRIES_MS;
  let best: { reading: Reading; reader: string } | null = null;
  const problems: string[] = [];
  for (const name of ai.readers) {
    const left = end - Date.now();
    if (left < 3000) break;
    try {
      const { reading } = await readWith(ai, name, jpegs, Math.min(left, ONE_TRY_MS));
      await noteProblem(ai, MODELS[name]!.company, null);
      best = { reading, reader: `${name} v${PROMPT_VERSION}` };
      if (sawProduct(reading)) break;
    } catch (e) {
      console.warn(`${name} could not read a photo:`, e instanceof Error ? e.message : e);
      problems.push(`${MODELS[name]!.label}: ${explain(e)}`);
      const problem = claudeKeyProblem(e);
      if (problem) await noteProblem(ai, MODELS[name]!.company, problem);
    }
  }
  return best ?? { problem: problems.join(" ") || "No AI model is set up to read it." };
}

/** Counts one more reading today. Returns false, and counts nothing, if the household is at its limit. */
async function countReading(env: Env, household: string, limit = MAX_A_DAY): Promise<boolean> {
  const counted = await env.DB.prepare(
    `INSERT INTO photo_counts (household_id, day, photos) VALUES (?, ?, 1)
     ON CONFLICT DO UPDATE SET photos = CASE WHEN day = excluded.day THEN photos + 1 ELSE 1 END, day = excluded.day
     WHERE day <> excluded.day OR photos < ? RETURNING photos`,
  ).bind(household, Math.floor(Date.now() / DAY), limit).first();
  return counted !== null;
}

/** Marks a scan's photo as waiting to be read. Returns false if no model is set up, or the day's limit is reached. */
export async function queueReading(env: Env, household: string, scan: string): Promise<boolean> {
  if (!(await loadAi(env, household)).readers.length) return false;
  if (!(await countReading(env, household))) return false;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO photo_readings (household_id, scan_id, state, created_at, updated_at) VALUES (?, ?, 'waiting', ?, ?)
     ON CONFLICT DO UPDATE SET state = 'waiting', problem = NULL, updated_at = excluded.updated_at`,
  ).bind(household, scan, now, now).run();
  return true;
}

/** Reads a waiting photo and saves what it says. */
export async function readPhoto(env: Env, household: string, scan: string): Promise<void> {
  const row = await env.DB.prepare(
    `SELECT hex(p.jpeg) AS jpeg, CASE WHEN b.jpeg IS NOT NULL THEN hex(b.jpeg) END AS barcode FROM scan_photos p
     LEFT JOIN barcode_photos b ON b.household_id = p.household_id AND b.scan_id = p.scan_id
     WHERE p.household_id = ? AND p.scan_id = ?`,
  ).bind(household, scan).first<{ jpeg: string; barcode: string | null }>();
  await env.DB.prepare("UPDATE photo_readings SET tries = tries + 1, problem = NULL, updated_at = ? WHERE household_id = ? AND scan_id = ?")
    .bind(Date.now(), household, scan).run();
  const photos = row ? [row.jpeg, row.barcode].flatMap((p) => (p ? [fromHex(p)] : [])) : [];
  const answer = row ? await readWithChosen(await loadAi(env, household), photos) : { problem: "The photo is gone." };
  const read = "reading" in answer ? answer : null;
  const gtin = read && parseBarcode(read.reading.barcode);
  if (gtin) {
    // So that the page can say what that number is.
    const known = lookUp(env, gtin).catch((e) => console.warn("Looking up a number from a photo failed:", e));
    await Promise.race([known, new Promise((done) => setTimeout(done, LOOKUP_MS))]);
  }
  await env.DB.prepare(
    read
      ? "UPDATE photo_readings SET state = 'done', reading = ?, reader = ?, updated_at = ? WHERE household_id = ? AND scan_id = ?"
      : `UPDATE photo_readings SET reading = COALESCE(?, reading), problem = ?, updated_at = ?,
           state = CASE WHEN tries % ${MAX_TRIES} = 0 THEN 'failed' ELSE 'waiting' END WHERE household_id = ? AND scan_id = ?`,
  ).bind(read ? JSON.stringify(read.reading) : null, "problem" in answer ? answer.problem : answer.reader, Date.now(), household, scan).run();
}

/** Part of the 5-minute job: tries again where every model failed or the work was cut off. */
export async function retryReadings(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT household_id, scan_id FROM photo_readings WHERE state = 'waiting' AND updated_at < ?
     ORDER BY updated_at LIMIT 3`,
  ).bind(Date.now() - RETRY_AFTER).all<{ household_id: string; scan_id: string }>();
  for (const r of results) {
    // Tries of a photo that was already let in, so they count but aren't refused.
    await countReading(env, r.household_id, Number.MAX_SAFE_INTEGER);
    await readPhoto(env, r.household_id, r.scan_id);
  }
}

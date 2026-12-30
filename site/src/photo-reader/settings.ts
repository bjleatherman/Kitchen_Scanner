import { decrypt, encrypt } from "../crypto";
import type { Env } from "../env";
import { checkClaudeKey } from "./claude";
import { MODELS, type Company, type Model } from "./models";

// Which models a household reads its photos with, and its own keys for them.

export interface SavedKey { ending: string; problem: string | null; added_at: number }

export interface Ai {
  env: Env;
  household: string;
  /** Never put these on a page. */
  keys: Partial<Record<Company, string>>;
  saved: Partial<Record<Company, SavedKey>>;
  /** The models to try, in order. Only ones that can be used now. */
  readers: string[];
}

const vault = (env: Env): Env => ({ ...env, TOKEN_KEY: env.AI_TOKEN_KEY ?? env.TOKEN_KEY });

export const isReady = (ai: Ai, m: Model) => (m.company === "Cloudflare" ? Boolean(ai.env.AI) : Boolean(ai.keys[m.company]));

const usable = (ai: Ai, names: string) =>
  names.split(",").map((n) => n.trim()).filter((n) => Object.hasOwn(MODELS, n) && isReady(ai, MODELS[n]!));

export async function loadAi(env: Env, household: string): Promise<Ai> {
  const ai: Ai = { env, household, keys: {}, saved: {}, readers: [] };
  const { results } = await env.DB.prepare("SELECT * FROM ai_keys WHERE household_id = ?")
    .bind(household).all<SavedKey & { company: Company; key: string }>();
  for (const { company, key, ending, problem, added_at } of results) {
    ai.saved[company] = { ending, problem, added_at };
    try {
      ai.keys[company] = await decrypt(vault(env), household, key);
    } catch {
      // The site's own encryption key has changed since.
      ai.saved[company]!.problem = "This key can't be read any more. Add it again.";
    }
  }
  const chosen = await env.DB.prepare("SELECT photo_readers FROM households WHERE id = ?")
    .bind(household).first<string>("photo_readers");
  ai.readers = usable(ai, chosen ?? "");
  // Also when the chosen models can't be used any more, for example after removing a key.
  if (!ai.readers.length && chosen !== "") ai.readers = usable(ai, env.PHOTO_READERS ?? "");
  return ai;
}

/** Saves which models to use. An empty list turns reading off. */
export async function chooseReaders(ai: Ai, names: string[]): Promise<void> {
  const readers = [...new Set(names)].filter((n) => Object.hasOwn(MODELS, n) && isReady(ai, MODELS[n]!));
  await ai.env.DB.prepare("UPDATE households SET photo_readers = ? WHERE id = ?")
    .bind(readers.join(","), ai.household).run();
}

/** Checks a Claude key with Anthropic and saves it. Returns what is wrong with it, if anything. */
export async function saveClaudeKey(env: Env, household: string, userId: string, key: string): Promise<string | null> {
  if (key.startsWith("sk-ant-oat")) return "That's a sign-in token for a Claude subscription. Apps need an API key.";
  if (!/^sk-ant-[\x21-\x7e]{10,300}$/.test(key)) return "That doesn't look like a Claude API key. It starts with sk-ant-.";
  const problem = await checkClaudeKey(key);
  if (problem) return problem;
  await env.DB.prepare(
    `INSERT OR REPLACE INTO ai_keys (household_id, company, key, ending, added_at, added_by) VALUES (?, 'Claude', ?, ?, ?, ?)`,
  ).bind(household, await encrypt(vault(env), household, key), key.slice(-4), Date.now(), userId).run();
  return null;
}

export const removeKey = (env: Env, household: string, company: Company) =>
  env.DB.prepare("DELETE FROM ai_keys WHERE household_id = ? AND company = ?").bind(household, company).run();

/** Remembers why a company turned a key down, or that it works again. */
export async function noteProblem(ai: Ai, company: Company, problem: string | null): Promise<void> {
  if (!ai.saved[company] || ai.saved[company]!.problem === problem) return;
  await ai.env.DB.prepare("UPDATE ai_keys SET problem = ? WHERE household_id = ? AND company = ? AND added_at = ?")
    .bind(problem, ai.household, company, ai.saved[company]!.added_at).run();
  ai.saved[company]!.problem = problem;
}

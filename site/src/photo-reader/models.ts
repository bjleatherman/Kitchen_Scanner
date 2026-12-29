import { claude } from "./claude";
import { cloudflare } from "./cloudflare";
import type { Env } from "../env";

// Every AI that can read a product photo. To add one from Cloudflare or Claude, add a line.
// For another company, write a file like claude.ts and use it here.

/** The text a model answered, and how much it was given and wrote. */
export interface Answer { text: string; tokensIn: number; tokensOut: number }

export type Ask = (env: Env, model: string, jpeg: Uint8Array, signal: AbortSignal) => Promise<Answer>;

export interface Model {
  label: string;
  company: "Cloudflare" | "Claude";
  id: string;
  ask: Ask;
  /** US dollars per million tokens, checked 2026-12-29. Only used to show what a photo cost. */
  price: { in: number; out: number };
}

export const MODELS: Record<string, Model> = {
  "gemma-4": { label: "Gemma 4", company: "Cloudflare", id: "@cf/google/gemma-4-26b-a4b-it", ask: cloudflare, price: { in: 0.1, out: 0.3 } },
  "qwen-3.8": { label: "Qwen 3.8", company: "Cloudflare", id: "@cf/qwen/qwen3.8-27b", ask: cloudflare, price: { in: 0.45, out: 3.2 } },
  "claude-haiku": { label: "Claude Haiku 5.5", company: "Claude", id: "claude-haiku-5-5", ask: claude, price: { in: 0.1, out: 0.5 } },
  "claude-sonnet": { label: "Claude Sonnet 5.6", company: "Claude", id: "claude-sonnet-5-6", ask: claude, price: { in: 2, out: 10 } },
  "claude-opus": { label: "Claude Opus 5.6", company: "Claude", id: "claude-opus-5-6", ask: claude, price: { in: 4, out: 20 } },
};

export const isReady = (env: Env, m: Model) => Boolean(m.company === "Claude" ? env.ANTHROPIC_API_KEY : env.AI);

/** The models in the PHOTO_READERS setting that can be used, in order. */
export const chosenModels = (env: Env): string[] =>
  (env.PHOTO_READERS ?? "").split(",").map((name) => name.trim())
    .filter((name) => Object.hasOwn(MODELS, name) && isReady(env, MODELS[name]!));

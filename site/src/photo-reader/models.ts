import { claude } from "./claude";
import { cloudflare } from "./cloudflare";
import type { Ai } from "./settings";

// Every AI that can read a product photo. To add one from Cloudflare or Claude, add a line.
// For another company, write a file like claude.ts, use it here, and give it a place for its key in
// settings.ts and on the Settings page.

/** The text a model answered, and how much it was given and wrote. */
export interface Answer { text: string; tokensIn: number; tokensOut: number }

export type Ask = (ai: Ai, model: string, jpegs: Uint8Array[], signal: AbortSignal) => Promise<Answer>;

/** Every one but Cloudflare needs a key, saved per household in ai_keys. */
export type Company = "Cloudflare" | "Claude";

export interface Model {
  label: string;
  company: Company;
  id: string;
  ask: Ask;
  /** US dollars per million tokens, checked 2026-12-29. Only used to show what a photo cost. */
  price: { in: number; out: number };
  /** Roughly what 1,000 photos cost at that price, shown in Settings. */
  thousand: string;
}

export const MODELS: Record<string, Model> = {
  "gemma-4": { label: "Gemma 4", company: "Cloudflare", id: "@cf/google/gemma-4-26b-a4b-it", ask: cloudflare, price: { in: 0.1, out: 0.3 }, thousand: "$0.20" },
  "qwen-3.8": { label: "Qwen 3.8", company: "Cloudflare", id: "@cf/qwen/qwen3.8-27b", ask: cloudflare, price: { in: 0.45, out: 3.2 }, thousand: "$1" },
  "claude-haiku": { label: "Claude Haiku 5.5", company: "Claude", id: "claude-haiku-5-5", ask: claude, price: { in: 0.1, out: 0.5 }, thousand: "$0.40" },
  "claude-sonnet": { label: "Claude Sonnet 5.6", company: "Claude", id: "claude-sonnet-5-6", ask: claude, price: { in: 2, out: 10 }, thousand: "$7" },
  "claude-opus": { label: "Claude Opus 5.6", company: "Claude", id: "claude-opus-5-6", ask: claude, price: { in: 4, out: 20 }, thousand: "$15" },
};

import type { Env } from "./env";
import type { KrogerProduct } from "./kroger";
import { searchWords, type Reading } from "./photo-reader";
import { searchAtStore, type HouseholdStore } from "./stock";

// When a store has nothing for the full name of an item, asks for less and less of it.
// What that finds is similar, not the same, so a person always has to pick it.

/** Each try is a call to Kroger, and all households share one daily allowance. */
const TRIES = 4;

const SIZE = /\b\d+(?:[.,]\d+)?\s*-?\s*(?:fl\.?\s*oz|oz|ounces?|lbs?|pounds?|kg|g|mg|ml|cl|l|liters?|litres?|gal(?:lons?)?|qt|pt|ct|count|pk|packs?|rolls?|sheets?)\b\.?/giu;
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** What to search for instead, closest first. */
export function looser(query: string, details: Reading | null): string[] {
  const tries: string[] = [];
  if (details) {
    const { brand, product, variety, category } = details;
    tries.push(searchWords({ ...details, variety: "" }), `${product} ${variety}`, product || `${brand} ${variety}`, category);
  }
  const plain = query.replace(/\([^)]*\)/g, " ").replace(SIZE, " ");
  // Databases write names like "Black Beans, Low Sodium", with what it is before the comma.
  const main = plain.split(/[,;|]| - /).find((part) => words(part).length) ?? "";
  // In English what it is comes last, after the brand and the kind.
  const last = (n: number) => main.trim().split(/\s+/).slice(-n).join(" ");
  tries.push(plain, main, last(3), last(2), last(1));

  const seen = new Set([words(query).join(" ")]);
  return tries
    .filter((t) => {
      const key = words(t).join(" ");
      return key.length >= 3 && !seen.has(key) && Boolean(seen.add(key));
    })
    .map((t) => t.replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, ""))
    .slice(0, TRIES);
}

/** Those that share most with the item first, counting its size. */
function closestFirst(found: KrogerProduct[], query: string, size: string): KrogerProduct[] {
  const wanted = new Set(words(`${query} ${size}`));
  const shared = (p: KrogerProduct) =>
    new Set(words(`${p.brand ?? ""} ${p.name} ${p.size ?? ""}`).filter((w) => wanted.has(w))).size;
  return found.map((p) => ({ p, n: shared(p) })).sort((a, b) => b.n - a.n).map(({ p }) => p);
}

export interface Found {
  results: KrogerProduct[];
  /** True when nothing matched the search itself, and these came from a looser one. */
  similar: boolean;
}

/** `details` is what is known about the item, if that is what is being searched for. */
export async function searchOrSimilar(
  env: Env, store: HouseholdStore | null, query: string, details: Reading | null,
): Promise<Found> {
  const results = await searchAtStore(env, store, query);
  if (results.length) return { results, similar: false };
  for (const term of looser(query, details)) {
    const found = await searchAtStore(env, store, term);
    if (found.length) return { results: closestFirst(found, query, details?.size ?? ""), similar: true };
  }
  return { results: [], similar: false };
}

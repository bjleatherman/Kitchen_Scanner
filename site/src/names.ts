// Free backup databases. They only supply a name and photo to help a person pick the
// right Kroger product. They never cause anything to be added to the cart.

export interface NameMatch {
  name: string;
  brand: string | null;
  size: string | null;
  imageUrl: string | null;
  source: "openfoodfacts" | "upcitemdb";
}

/** answered is false when a service was down or over its limit, so the lookup should be retried. */
export interface NameLookup {
  match: NameMatch | null;
  answered: boolean;
}

const HEADERS = { "User-Agent": "KitchenScanner/0.1", Accept: "application/json" };
const https = (u?: string) => (u?.startsWith("https://") ? u : null);

async function openFoodFacts(gtin: string): Promise<NameMatch | null> {
  const fields = "product_name,brands,quantity,image_front_small_url";
  const res = await fetch(
    `https://world.openfoodfacts.org/api/v2/product/${gtin}.json?product_type=all&fields=${fields}`,
    { headers: HEADERS, signal: AbortSignal.timeout(5000) },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Open Food Facts ${res.status}`);
  const { product: p } = await res.json<{
    product?: {
      product_name?: string;
      brands?: string;
      quantity?: string;
      image_front_small_url?: string;
    };
  }>();
  if (!p?.product_name) return null;
  return {
    name: p.product_name,
    brand: p.brands?.split(",")[0]?.trim() || null,
    size: p.quantity || null,
    imageUrl: https(p.image_front_small_url),
    source: "openfoodfacts",
  };
}

async function upcItemDb(gtin: string): Promise<NameMatch | null> {
  const res = await fetch(`https://api.upcitemdb.com/prod/trial/lookup?upc=${gtin}`, {
    headers: HEADERS,
    signal: AbortSignal.timeout(5000),
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`UPCitemdb ${res.status}`);
  const body = await res.json<{
    items?: { title?: string; brand?: string; size?: string; images?: string[] }[];
  }>();
  const item = body.items?.[0];
  if (!item?.title) return null;
  return {
    name: item.title,
    brand: item.brand || null,
    size: item.size || null,
    imageUrl: https(item.images?.find((i) => i.startsWith("https://"))),
    source: "upcitemdb",
  };
}

export async function lookUpName(gtin: string): Promise<NameLookup> {
  let answered = true;
  for (const source of [openFoodFacts, upcItemDb]) {
    try {
      const match = await source(gtin);
      if (match) return { match, answered: true };
    } catch (e) {
      console.warn("name lookup failed", e instanceof Error ? e.message : e);
      answered = false;
    }
  }
  return { match: null, answered };
}

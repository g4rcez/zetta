import { z } from "zod";
import { frontLabel, type Amount, type Product, type SealRule } from "@zetta/core/product-label";

/**
 * A product by its barcode, from Open Food Facts (https://world.openfoodfacts.org, open data under the ODbL) and its sister databases for
 * cosmetics and other goods. ANVISA publishes no product list by barcode, so the facts come from here and only the rule is ANVISA's.
 * Anyone can edit these databases: every text is cleaned and cut, and every number is checked.
 */
const HOME = "https://world.openfoodfacts.org";
/** The food database sends a product of another kind to the database that holds it: these addresses and no other are followed. */
const HOSTS = new Set([
  "world.openfoodfacts.org",
  "world.openbeautyfacts.org",
  "world.openproductsfacts.org",
  "world.openpetfoodfacts.org",
]);
// They ask every client to say who it is.
const HEADERS = { "user-agent": "Zetta/1.0 (https://github.com/g4rcez/zetta)" };
const FIELDS =
  "product_name,product_name_pt,brands,quantity,product_quantity_unit,nutrition_data_per,product_type,categories_tags,ingredients_text,ingredients_text_pt,allergens_tags,traces_tags,additives_tags,nutriments,last_modified_t";
const TIMEOUT_MS = 10_000;
const MAX_BODY = 500_000;

export class ProductError extends Error {
  constructor(readonly code: "NOT_FOUND" | "BUSY" | "UNREACHABLE") {
    super(code);
  }
}

const tags = z.array(z.string()).catch([]);
const text = z.string().nullish().catch(null);
const answer = z.object({
  product: z.object({
    product_name: text,
    product_name_pt: text,
    brands: text,
    quantity: text,
    product_quantity_unit: text,
    nutrition_data_per: text,
    product_type: text,
    categories_tags: tags,
    ingredients_text: text,
    ingredients_text_pt: text,
    allergens_tags: tags,
    traces_tags: tags,
    additives_tags: tags,
    nutriments: z.record(z.string(), z.unknown()).catch({}),
    last_modified_t: z.number().nullish().catch(null),
  }),
});
type Raw = z.infer<typeof answer>["product"];

/** One line of plain text: no control or direction-changing characters, cut to size. Null when nothing is left. */
function plain(value: string | null | undefined, max: number): string | null {
  const line = (value ?? "")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line ? line.slice(0, max) : null;
}

/** "en:tree-nuts" as "tree nuts". */
const names = (list: string[]) =>
  list.flatMap((tag) => plain(tag.replace(/^[a-z]{2,3}:/, "").replaceAll("-", " "), 60) ?? []);

const BOUNDS: Record<string, Amount["bound"]> = {
  "<": "at_most",
  "≤": "at_most",
  "<=": "at_most",
  ">": "at_least",
  "≥": "at_least",
  ">=": "at_least",
};
/** A nutrient per 100 g or ml, in grams. 100 g cannot hold more than 100 g of one, so another number is a typing mistake. */
function amount(raw: Raw, name: string, max = 100): Amount | null {
  const value = raw.nutriments[`${name}_100g`];
  if (typeof value !== "number" || !(value >= 0 && value <= max)) return null;
  const modifier = raw.nutriments[`${name}_modifier`];
  // "~" is a value the database worked out by itself, and a mark we do not know is not trusted either.
  const bound = modifier ? (BOUNDS[String(modifier)] ?? "estimate") : "exact";
  return { value: Math.round(value * 1000) / 1000, bound };
}
const known = (a: Amount | null) => (a && a.bound !== "estimate" ? a.value : null);

/** Annex XVI of IN 75/2020, as categories of the database: never the seal, or never while nothing was added. */
const EXEMPT = [
  "en:vegetable-oils",
  "en:salts",
  "en:dried-milks",
  "en:powdered-milks",
  "en:milk-powders",
  "en:whole-milks",
  "en:semi-skimmed-milks",
  "en:skimmed-milks",
  "en:infant-formulas",
  "en:baby-milks",
  "en:dietary-supplements",
  "en:alcoholic-beverages",
];
const DEPENDS = [
  "en:milks",
  "en:cheeses",
  "en:fermented-milk-products",
  "en:meats",
  "en:fishes",
  "en:seafood",
  "en:eggs",
  "en:flours",
  "en:nuts",
  "en:seeds",
  "en:fruits",
  "en:vegetables",
  "en:legumes",
  "en:cereal-grains",
  "en:mushrooms",
];
const sealRule = (categories: string[]): SealRule =>
  EXEMPT.some((c) => categories.includes(c))
    ? "exempt"
    : DEPENDS.some((c) => categories.includes(c))
      ? "depends"
      : "applies";

/** What the database answered, as a product. Exported for its test. */
export function toProduct(gtin: string, raw: Raw, host: string): Product {
  const food = raw.product_type === "food" || (!raw.product_type && host === new URL(HOME).host);
  const unit = raw.product_quantity_unit?.toLowerCase();
  const form =
    raw.nutrition_data_per === "100ml" || unit === "ml"
      ? "liquid"
      : unit === "g"
        ? "solid"
        : "unknown";
  const sodium = amount(raw, "sodium");
  const sugars = amount(raw, "sugars");
  return {
    gtin,
    kind: food ? "food" : "other",
    name: plain(raw.product_name_pt, 200) ?? plain(raw.product_name, 200),
    brand: plain(raw.brands, 120),
    quantity: plain(raw.quantity, 60),
    ingredients: plain(raw.ingredients_text_pt, 4000) ?? plain(raw.ingredients_text, 4000),
    allergens: names(raw.allergens_tags).slice(0, 30),
    traces: names(raw.traces_tags).slice(0, 30),
    additives: raw.additives_tags
      .flatMap((tag) => /^en:e(\d{3,4}[a-z]{0,4})$/.exec(tag)?.[1] ?? [])
      .slice(0, 60),
    form,
    nutrition: {
      energyKcal: known(amount(raw, "energy-kcal", 950)),
      carbohydrates: known(amount(raw, "carbohydrates")),
      sugars: known(sugars),
      fat: known(amount(raw, "fat")),
      protein: known(amount(raw, "proteins")),
      fiber: known(amount(raw, "fiber")),
    },
    label: food
      ? frontLabel({
          form,
          seal: sealRule(raw.categories_tags),
          addedSugars: amount(raw, "added-sugars"),
          sugars,
          saturatedFat: amount(raw, "saturated-fat"),
          sodiumMg: sodium && { ...sodium, value: Math.round(sodium.value * 1000) },
        })
      : null,
    source: {
      url: `https://${host}/product/${gtin}`,
      updatedAt: raw.last_modified_t ? new Date(raw.last_modified_t * 1000).toISOString() : null,
    },
  };
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Looks a checked barcode up. Only its digits leave the server: not who asks. */
export async function lookUpProduct(gtin: string, get: Fetch = fetch): Promise<Product> {
  let url = new URL(`${HOME}/api/v2/product/${gtin}.json?product_type=all&fields=${FIELDS}`);
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const ask = () => get(url.href, { headers: HEADERS, redirect: "manual", signal });
    let res = await ask();
    if (res.status >= 300 && res.status < 400) {
      url = new URL(res.headers.get("location") ?? "", url);
      if (url.protocol !== "https:" || !HOSTS.has(url.host)) throw new ProductError("UNREACHABLE");
      res = await ask();
    }
    if (res.status === 404) throw new ProductError("NOT_FOUND");
    if (res.status === 429) throw new ProductError("BUSY");
    if (!res.ok) throw new ProductError("UNREACHABLE");
    const body = await res.text();
    if (body.length > MAX_BODY) throw new ProductError("UNREACHABLE");
    const parsed = answer.safeParse(JSON.parse(body));
    // A number nobody added answers without a product.
    if (!parsed.success) throw new ProductError("NOT_FOUND");
    return toProduct(gtin, parsed.data.product, url.host);
  } catch (error) {
    if (error instanceof ProductError) throw error;
    throw new ProductError("UNREACHABLE");
  }
}

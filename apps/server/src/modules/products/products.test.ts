import { describe, expect, test } from "bun:test";

import { AccessError } from "../identity/access";
import { lookUpProduct, ProductError } from "./open-food-facts";
import { createProductRoutes } from "./routes";

const COLA = "7894900011517";
/** The database, answering from a table of addresses (without their query). */
const database = (answers: Record<string, () => Response>) => {
  const asked: string[] = [];
  const get = async (url: string) => {
    const { origin, pathname } = new URL(url);
    asked.push(origin + pathname);
    return answers[origin + pathname]?.() ?? new Response("{}", { status: 404 });
  };
  return { get, asked };
};
const at = (gtin: string, host = "world.openfoodfacts.org") =>
  `https://${host}/api/v2/product/${gtin}.json`;
const found = (product: object) => () => Response.json({ status: 1, product });
const look = (product: object) =>
  lookUpProduct(COLA, database({ [at(COLA)]: found({ product_type: "food", ...product }) }).get);
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => "found",
    (e) => (e instanceof ProductError ? e.code : String(e)),
  );

describe("a product by its barcode", () => {
  test("a soft drink: high in added sugar per 100 ml, sodium below, fat not known", async () => {
    // As the database answered on 2026-12-24, shortened.
    const product = await look({
      product_name_pt: "Refrigerante Coca-Cola",
      product_name: "Coke",
      brands: "Coca-Cola",
      quantity: "2l",
      product_quantity_unit: "ml",
      nutrition_data_per: "100ml",
      allergens_tags: [],
      additives_tags: ["en:e150d", "en:e338", "not-an-additive"],
      nutriments: {
        "added-sugars_100g": 10.5714285714286,
        sugars_100g: 10.5714285714286,
        sodium_100g: 0.00514285714285714,
        "energy-kcal_100g": 44,
      },
      last_modified_t: 1797441827,
    });
    expect(product).toEqual({
      gtin: COLA,
      kind: "food",
      name: "Refrigerante Coca-Cola",
      brand: "Coca-Cola",
      quantity: "2l",
      ingredients: null,
      allergens: [],
      traces: [],
      additives: ["150d", "338"],
      form: "liquid",
      nutrition: {
        energyKcal: 44,
        carbohydrates: null,
        sugars: 10.571,
        fat: null,
        protein: null,
        fiber: null,
      },
      label: {
        seal: "applies",
        lines: [
          { nutrient: "added_sugars", verdict: "high", value: 10.571, limit: 7.5 },
          { nutrient: "saturated_fat", verdict: "unknown", value: null, limit: 3 },
          { nutrient: "sodium", verdict: "below", value: 5, limit: 300 },
        ],
      },
      source: {
        url: `https://world.openfoodfacts.org/product/${COLA}`,
        updatedAt: "2026-12-16T17:23:47.000Z",
      },
    });
  });

  test("soy oil never carries the seal, cheese only when something was added", async () => {
    const seal = async (categories_tags: string[]) => (await look({ categories_tags })).label?.seal;
    expect(await seal(["en:fats", "en:vegetable-oils", "en:soybean-oils"])).toBe("exempt");
    expect(await seal(["en:dairies", "en:cheeses"])).toBe("depends");
    expect(await seal(["en:dairies", "en:condensed-milks"])).toBe("applies");
  });

  test("numbers no food can have, estimates and values of the wrong type are not used", async () => {
    const product = await look({
      product_quantity_unit: "g",
      nutriments: {
        sugars_100g: 750,
        "added-sugars_100g": 0,
        "added-sugars_modifier": "~",
        "saturated-fat_100g": "9",
        sodium_100g: -1,
        fat_100g: 8,
        fat_modifier: "~",
      },
    });
    expect(product.label?.lines.map((l) => l.verdict)).toEqual(["unknown", "unknown", "unknown"]);
    expect(product.nutrition).toMatchObject({ sugars: null, fat: null });
  });

  test("text anyone could write is one clean line, cut to size", async () => {
    const product = await look({
      product_name: "Bis\u202Ecoito\n\u0007 \u200Bde  leite",
      brands: "x".repeat(5000),
      allergens_tags: ["en:milk", "pt:amêndoa-torrada"],
    });
    expect(product.name).toBe("Bis coito de leite");
    expect(product.brand).toHaveLength(120);
    expect(product.allergens).toEqual(["milk", "amêndoa torrada"]);
  });

  test("a shampoo is followed to its own database and has no food label", async () => {
    const db = database({
      [at(COLA)]: () =>
        new Response(null, {
          status: 302,
          headers: { location: at(COLA, "world.openbeautyfacts.org") },
        }),
      [at(COLA, "world.openbeautyfacts.org")]: found({
        product_type: "beauty",
        product_name: "Shampoo",
      }),
    });
    expect(await lookUpProduct(COLA, db.get)).toMatchObject({
      kind: "other",
      name: "Shampoo",
      label: null,
      source: { url: `https://world.openbeautyfacts.org/product/${COLA}` },
    });
  });

  test("a redirect to any other address is not followed", async () => {
    for (const location of ["https://example.invalid/x", "http://world.openfoodfacts.org/x"]) {
      const db = database({
        [at(COLA)]: () => new Response(null, { status: 302, headers: { location } }),
      });
      expect(await codeOf(lookUpProduct(COLA, db.get))).toBe("UNREACHABLE");
      expect(db.asked).toEqual([at(COLA)]);
    }
  });

  test("unknown, busy, broken and unreachable are told apart", async () => {
    const answers = (res: () => Response) =>
      codeOf(lookUpProduct(COLA, database({ [at(COLA)]: res }).get));
    expect(await answers(() => Response.json({ status: 0 }, { status: 404 }))).toBe("NOT_FOUND");
    expect(await answers(() => Response.json({ status: 0 }))).toBe("NOT_FOUND");
    expect(await answers(() => new Response("", { status: 429 }))).toBe("BUSY");
    expect(await answers(() => new Response("<html>"))).toBe("UNREACHABLE");
    expect(await codeOf(lookUpProduct(COLA, () => Promise.reject(new Error("offline"))))).toBe(
      "UNREACHABLE",
    );
  });
});

describe("GET /api/products/:gtin", () => {
  const asked: string[] = [];
  const app = (signedIn: boolean) =>
    createProductRoutes(
      {
        access: {
          requireActive: async () => {
            if (!signedIn) throw new AccessError("SIGN_IN_REQUIRED");
            return {} as never;
          },
        },
        lookUp: async (gtin) => {
          asked.push(gtin);
          return { gtin } as never;
        },
      },
      ["https://zetta.example.invalid"],
    );
  const get = (gtin: string, signedIn = true) =>
    app(signedIn).handle(new Request(`https://zetta.example.invalid/api/products/${gtin}`));

  test("answers a signed-in person, and looks up only a real barcode", async () => {
    expect(await (await get(COLA)).json()).toEqual({ product: { gtin: COLA } });
    expect((await get("7894900011518")).status).toBe(404);
    expect((await get("..%2Fsearch")).status).toBe(404);
    expect(asked).toEqual([COLA]);
  });

  test("a stranger cannot use it", async () => {
    expect((await get(COLA, false)).status).toBe(401);
    expect(asked).toEqual([COLA]);
  });
});

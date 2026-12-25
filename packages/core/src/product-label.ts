/**
 * What ANVISA's front-of-pack rule says about a food: the magnifying glass with "ALTO EM" (high in) added sugar, saturated fat or sodium.
 * The limits and the foods that never carry it are annexes XV and XVI of Instrução Normativa 75/2020:
 * https://anvisalegis.datalegis.net (IN 75, 8 October 2020). Pure: the server reads the product, the web app shows the answer.
 */

export const LABEL_NUTRIENTS = ["added_sugars", "saturated_fat", "sodium"] as const;
export type LabelNutrient = (typeof LABEL_NUTRIENTS)[number];

/** Annex XV: this much or more per 100 g of a solid food or 100 ml of a liquid one. Grams, and milligrams for sodium. */
const LIMITS: Record<LabelNutrient, { solid: number; liquid: number }> = {
  added_sugars: { solid: 15, liquid: 7.5 },
  saturated_fat: { solid: 6, liquid: 3 },
  sodium: { solid: 600, liquid: 300 },
};

/** `unknown`: the data is missing, is an estimate, or fits both answers. It is never read as "low". */
export type LabelVerdict = "high" | "below" | "unknown";
/**
 * `applies`: the rule is for this food. `exempt`: annex XVI forbids the seal on it, whatever it holds (oil, salt, milk). `depends`: annex
 * XVI forbids it only while nothing was added (cheese, nuts, meat), which the data does not say.
 */
export type SealRule = "applies" | "exempt" | "depends";
export type LabelLine = {
  nutrient: LabelNutrient;
  verdict: LabelVerdict;
  /** Per 100 g or 100 ml. Null when it is not known. */
  value: number | null;
  /** Null when it is not known whether the food is a solid or a liquid. */
  limit: number | null;
};
export type FrontLabel = { seal: SealRule; lines: LabelLine[] };

/** An amount as its source gives it: exact, at most, at least, or only an estimate. */
export type Amount = { value: number; bound: "exact" | "at_most" | "at_least" | "estimate" };
export type FoodForm = "solid" | "liquid" | "unknown";

function verdictOf(
  amount: Amount | null,
  limit: { solid: number; liquid: number },
  form: FoodForm,
): LabelVerdict {
  if (!amount || amount.bound === "estimate") return "unknown";
  // Not knowing the form, only an amount past the higher limit or under the lower one is sure.
  const from = form === "liquid" ? limit.liquid : limit.solid;
  const under = form === "solid" ? limit.solid : limit.liquid;
  if (amount.value >= from && amount.bound !== "at_most") return "high";
  if (amount.value < under && amount.bound !== "at_least") return "below";
  return "unknown";
}

export function frontLabel(food: {
  form: FoodForm;
  seal: SealRule;
  addedSugars: Amount | null;
  /** All the sugars: the added ones cannot be more, so a low total settles them when they are not known. */
  sugars: Amount | null;
  saturatedFat: Amount | null;
  sodiumMg: Amount | null;
}): FrontLabel {
  const { form } = food;
  const line = (nutrient: LabelNutrient, amount: Amount | null): LabelLine => ({
    nutrient,
    verdict: verdictOf(amount, LIMITS[nutrient], form),
    value: amount && amount.bound !== "estimate" ? amount.value : null,
    limit: form === "unknown" ? null : LIMITS[nutrient][form],
  });
  const added = line("added_sugars", food.addedSugars);
  if (added.verdict === "unknown" && verdictOf(food.sugars, LIMITS.added_sugars, form) === "below")
    added.verdict = "below";
  return {
    seal: food.seal,
    lines: [added, line("saturated_fat", food.saturatedFat), line("sodium", food.sodiumMg)],
  };
}

/** A product read by its barcode. Every text comes from a public database anyone can edit: show it as text, never act on it. */
export type Product = {
  gtin: string;
  /** `other`: not a food (a shampoo, a cleaner), so the label rule is not about it. */
  kind: "food" | "other";
  name: string | null;
  brand: string | null;
  quantity: string | null;
  ingredients: string | null;
  /** Taxonomy names without their language ("milk", "gluten"). Empty means nobody recorded any, not that there are none. */
  allergens: string[];
  traces: string[];
  /** INS numbers of the additives ("322i"). */
  additives: string[];
  form: FoodForm;
  /** Per 100 g or 100 ml. An estimate is left out. */
  nutrition: {
    energyKcal: number | null;
    carbohydrates: number | null;
    sugars: number | null;
    fat: number | null;
    protein: number | null;
    fiber: number | null;
  };
  /** Null for what is not a food. */
  label: FrontLabel | null;
  source: { url: string; updatedAt: string | null };
};

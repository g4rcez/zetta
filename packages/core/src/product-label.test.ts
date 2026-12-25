import { expect, test } from "bun:test";

import { frontLabel, type Amount } from "./product-label";

const exact = (value: number): Amount => ({ value, bound: "exact" });
const nothing = { addedSugars: null, sugars: null, saturatedFat: null, sodiumMg: null };
const verdicts = (food: Partial<Parameters<typeof frontLabel>[0]>) =>
  frontLabel({ form: "solid", seal: "applies", ...nothing, ...food }).lines.map((l) => l.verdict);

test("a solid food is high from 15 g of added sugar, 6 g of saturated fat and 600 mg of sodium", () => {
  expect(
    verdicts({ addedSugars: exact(15), saturatedFat: exact(6), sodiumMg: exact(600) }),
  ).toEqual(["high", "high", "high"]);
  expect(
    verdicts({ addedSugars: exact(14.9), saturatedFat: exact(5.9), sodiumMg: exact(599) }),
  ).toEqual(["below", "below", "below"]);
});

test("a liquid is high from half of that", () => {
  expect(
    verdicts({
      form: "liquid",
      addedSugars: exact(7.5),
      saturatedFat: exact(3),
      sodiumMg: exact(300),
    }),
  ).toEqual(["high", "high", "high"]);
  expect(
    verdicts({
      form: "liquid",
      addedSugars: exact(7.4),
      saturatedFat: exact(2.9),
      sodiumMg: exact(299),
    }),
  ).toEqual(["below", "below", "below"]);
});

test("missing data and estimates are unknown, never low", () => {
  expect(verdicts({})).toEqual(["unknown", "unknown", "unknown"]);
  // Real case: a chocolate powder with 75 g of sugar per 100 g, whose added sugar the database estimates as 0.
  const label = frontLabel({
    form: "solid",
    seal: "applies",
    ...nothing,
    addedSugars: { value: 0, bound: "estimate" },
    sugars: exact(75),
  });
  expect(label.lines[0]).toEqual({
    nutrient: "added_sugars",
    verdict: "unknown",
    value: null,
    limit: 15,
  });
});

test("a low total of sugars settles the added ones", () => {
  expect(verdicts({ sugars: exact(3) })[0]).toBe("below");
  expect(verdicts({ sugars: { value: 3, bound: "estimate" } })[0]).toBe("unknown");
});

test("a bound settles only the side it is sure of", () => {
  expect(verdicts({ sodiumMg: { value: 700, bound: "at_most" } })[2]).toBe("unknown");
  expect(verdicts({ sodiumMg: { value: 500, bound: "at_most" } })[2]).toBe("below");
  expect(verdicts({ sodiumMg: { value: 700, bound: "at_least" } })[2]).toBe("high");
  expect(verdicts({ sodiumMg: { value: 500, bound: "at_least" } })[2]).toBe("unknown");
});

test("not knowing if it is a liquid, only what holds for both is said", () => {
  expect(verdicts({ form: "unknown", saturatedFat: exact(6) })[1]).toBe("high");
  expect(verdicts({ form: "unknown", saturatedFat: exact(4) })[1]).toBe("unknown");
  expect(verdicts({ form: "unknown", saturatedFat: exact(2) })[1]).toBe("below");
});

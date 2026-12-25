import { expect, test } from "bun:test";

import { isStoreGtin, parseGtin } from "./gtin";

test("reads the three kinds of number, with spaces or dashes", () => {
  expect(parseGtin("7891000100103")).toBe("7891000100103");
  expect(parseGtin(" 7 891000 100103 ")).toBe("7891000100103");
  expect(parseGtin("96385074")).toBe("96385074");
  // A UPC-A is written as the EAN-13 it is.
  expect(parseGtin("036000291452")).toBe("0036000291452");
});

test("refuses a wrong check digit, another length and anything that is not digits", () => {
  expect(parseGtin("7891000100104")).toBeNull();
  expect(parseGtin("7891000100130")).toBeNull();
  expect(parseGtin("789100010010")).toBeNull();
  expect(parseGtin("0000000000000")).toBeNull();
  expect(parseGtin("")).toBeNull();
  expect(parseGtin("../7891000100103")).toBeNull();
  expect(parseGtin("https://example.invalid/7891000100103")).toBeNull();
  expect(parseGtin("٧٨٩١٠٠٠١٠٠١٠٣")).toBeNull();
});

test("knows the numbers a shop makes for its own goods", () => {
  expect(isStoreGtin("2000000000008")).toBe(true);
  expect(isStoreGtin("7891000100103")).toBe(false);
});

/**
 * The number under a product's barcode (GTIN): EAN-13, EAN-8 or UPC-A, whose last digit checks the others. A UPC-A is an EAN-13 that
 * starts with 0, and is written as one. Null for anything else, so a misread or a mistyped number is never looked up.
 */
export function parseGtin(text: string): string | null {
  const digits = text.replace(/[\s-]/g, "");
  if (!/^(?:\d{8}|\d{12}|\d{13})$/.test(digits)) return null;
  const sum = [...digits]
    .reverse()
    .reduce((total, digit, at) => total + Number(digit) * (at % 2 ? 3 : 1), 0);
  if (sum % 10 !== 0 || /^0+$/.test(digits)) return null;
  return digits.length === 12 ? `0${digits}` : digits;
}

/** A number a shop gives its own goods (weighed cheese, bread): it means nothing outside that shop. */
export const isStoreGtin = (gtin: string) => gtin.length === 13 && /^0?2/.test(gtin);

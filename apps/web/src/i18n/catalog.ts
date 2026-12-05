/**
 * The shape another language must have, taken from the English text: the same keys, all strings. Plurals add one key: English has
 * `_one` and `_other`, and Portuguese also has `many` (a million of something), which i18next does not borrow from `_other`.
 */
export type Catalog<T> = {
  -readonly [K in keyof T]: T[K] extends string ? string : Catalog<T[K]>;
} & {
  [K in keyof T as K extends `${infer Base}_one` ? `${Base}_many` : never]: string;
};

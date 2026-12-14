/** The shape another language must have: the English keys, all strings, plus `_many` beside each `_one` (Portuguese has it). */
export type Catalog<T> = {
  -readonly [K in keyof T]: T[K] extends string ? string : Catalog<T[K]>;
} & {
  [K in keyof T as K extends `${infer Base}_one` ? `${Base}_many` : never]: string;
};

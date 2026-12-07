/** Columns worked out from the columns the server sends, kept apart from the components so they are easy to test. */
export type Column = readonly (number | null)[];

/** `part` as a share of `whole`, 0 to 100, at each moment both are known. */
export const percentColumn = (part: Column, whole: Column): (number | null)[] =>
  part.map((p, i) => {
    const w = whole[i];
    return p == null || w == null || w <= 0 ? null : (p / w) * 100;
  });

/** The requests that went well: all of them, less the 4xx and 5xx answers. */
export const okColumn = (all: Column, e4xx: Column, e5xx: Column): (number | null)[] =>
  all.map((n, i) => (n == null ? null : Math.max(0, n - (e4xx[i] ?? 0) - (e5xx[i] ?? 0))));

/** Whether any moment has a value. */
export const hasValues = (column: Column) => column.some((v) => v !== null);

/** The bars of a bar list: each is a share of the largest value, or of `whole` when the parts belong to one. */
export function widthOf(value: number, max: number): number {
  return max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
}

/** The one shape of every GET that returns a list. `nextCursor` is opaque; null means this was the last page. */
export type Page<T> = { items: T[]; nextCursor: string | null };

export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 100;

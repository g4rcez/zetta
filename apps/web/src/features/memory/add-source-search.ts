// Apart from the page: the route reads the address with it, and what a route's `validateSearch` imports loads with every page.

/** What the address holds: which way the source comes in. `url` is the default and stays out of the address. */
export type AddSourceSearch = { from?: "text" | "file" };
export const parseAddSourceSearch = (raw: Record<string, unknown>): AddSourceSearch =>
  raw.from === "text" || raw.from === "file" ? { from: raw.from } : {};

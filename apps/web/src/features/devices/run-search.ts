/**
 * The Run page keeps where a command runs in the address, so a reload, Back and a shared link show the same choice. The default (the first
 * computer that can take a command, or the server's sandbox) is left out. Pure, so the route and the tests share it.
 */
export type RunSearch = {
  /** `server`, or `device:<id>` of one of the person's computers. */
  on?: string;
};

const TARGET = /^(server|device:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** `validateSearch` for the route: anything that is not understood is dropped. */
export function parseRunSearch(raw: Record<string, unknown>): RunSearch {
  return typeof raw.on === "string" && TARGET.test(raw.on) ? { on: raw.on.toLowerCase() } : {};
}

/** The search with `patch` applied; a value of `undefined` takes the key out. */
export function withRunSearch(prev: RunSearch, patch: Partial<RunSearch>): RunSearch {
  return parseRunSearch({ ...prev, ...patch });
}

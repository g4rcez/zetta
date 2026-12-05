import { expect } from "bun:test";

type Item = Record<string, unknown> | string;
type Body = { items: Item[]; nextCursor: string | null };

/**
 * Checks one list route against the contract: the shape, the maximum of 100, and a walk one row at a time that neither loses nor
 * repeats a row. `get` sends a signed-in GET. Returns the items of the whole list, in order.
 */
export async function expectPage<T = Item>(
  get: (path: string) => Response | Promise<Response>,
  path: string,
  /** Where the next page goes: after the one before it, or in front of it (messages, where the next page is older). */
  next: "after" | "before" = "after",
): Promise<T[]> {
  const url = (params: Record<string, string>) => {
    const query = new URLSearchParams(params).toString();
    return `${path}${path.includes("?") ? "&" : "?"}${query}`;
  };
  const read = async (params: Record<string, string>) => {
    const response = await get(url(params));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Body;
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.nextCursor === null || typeof body.nextCursor === "string").toBe(true);
    return body;
  };
  const walk = async (limit: number) => {
    const items: Item[] = [];
    let cursor: string | null = null;
    do {
      const body: Body = await read({ limit: String(limit), ...(cursor ? { cursor } : {}) });
      expect(body.items.length).toBeLessThanOrEqual(limit);
      if (next === "after") items.push(...body.items);
      else items.unshift(...body.items);
      expect(items.length).toBeLessThanOrEqual(10_000);
      cursor = body.nextCursor;
    } while (cursor);
    return items;
  };
  expect((await get(url({ limit: "101" }))).status).toBe(400);
  expect((await get(url({ cursor: "nonsense" }))).status).toBe(400);
  const whole = await walk(100);
  expect(await walk(1)).toEqual(whole);
  return whole as T[];
}

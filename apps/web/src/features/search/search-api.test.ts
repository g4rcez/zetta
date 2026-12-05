import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import { flatItems } from "../../lib/page";
import { searchQueries } from "./search-api";

const calls: string[] = [];
const hit = (id: string) => ({ kind: "task", id, title: id });
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input), "http://web.test");
  calls.push(`${url.pathname}${url.search}`);
  return url.searchParams.get("cursor")
    ? Response.json({ items: [hit("two")], nextCursor: null })
    : Response.json({ items: [hit("one")], nextCursor: "next" });
}) as typeof fetch;

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

test("the palette takes the first page only", async () => {
  calls.length = 0;
  const hits = await client().fetchQuery(searchQueries.hits("a report", 12));
  expect(hits.map((h) => h.id)).toEqual(["one"]);
  expect(calls).toEqual(["/api/search?q=a+report&limit=12"]);
});

test("the search page follows the cursor", async () => {
  calls.length = 0;
  const data = await client().fetchInfiniteQuery({ ...searchQueries.pages("report"), pages: 2 });
  expect(flatItems(data).map((h) => h.id)).toEqual(["one", "two"]);
  expect(calls).toEqual(["/api/search?q=report", "/api/search?q=report&cursor=next"]);
});

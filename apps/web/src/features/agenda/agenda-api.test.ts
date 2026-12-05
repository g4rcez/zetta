import { expect, test } from "bun:test";

import { agendaApi } from "./agenda-api";

const calls: URL[] = [];
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input), "http://web.test");
  calls.push(url);
  return url.searchParams.get("cursor")
    ? Response.json({ items: [{ id: "two" }], nextCursor: null, external: [] })
    : Response.json({
        items: [{ id: "one" }],
        nextCursor: "next",
        external: [{ source: "ics", calendar: "Work", events: [] }],
      });
}) as typeof fetch;

test("a date range is read whole, with the linked calendars of the first page", async () => {
  const read = await agendaApi.list(
    new Date("2026-12-01T00:00:00Z"),
    new Date("2026-12-31T00:00:00Z"),
  );
  expect(read.items.map((i) => i.id)).toEqual(["one", "two"]);
  expect(read.external.map((c) => c.calendar)).toEqual(["Work"]);
  expect(calls.map((u) => u.searchParams.get("cursor"))).toEqual([null, "next"]);
  expect(calls[0]!.searchParams.get("from")).toBe("2026-12-01T00:00:00.000Z");
  expect(calls[0]!.searchParams.get("limit")).toBe("100");
});

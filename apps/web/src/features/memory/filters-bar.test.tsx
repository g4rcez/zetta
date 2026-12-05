import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { answerBots } from "@/test-support/fake-bots";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const BOT = "00000000-0000-7000-8000-000000000001";
// The bot pickers ask the server.
(globalThis as { fetch: unknown }).fetch = async (input: URL | string) =>
  answerBots(input, [{ id: BOT, name: "Bartender" }]) ??
  Response.json({ error: { code: "TEST", message: String(input) } }, { status: 500 });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const press = async (el: { dispatchEvent(e: never): unknown } | null | undefined) => {
  if (!el) throw new Error(`missing element in: ${win.document.body.textContent}`);
  await act(
    async () => void el.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};

const mount = async (address: Record<string, unknown>) => {
  const { FiltersBar } = await import("./filters-bar");
  const { filterOf, activeCount, parseMemorySearch } = await import("./memory-filters");
  const search = parseMemorySearch(address);
  const filter = filterOf(search);
  const changes: Record<string, unknown>[] = [];
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <FiltersBar
          search={search}
          filter={filter}
          set={(next) => void changes.push(next)}
          clear={() => void changes.push({ clear: true })}
          active={activeCount(filter)}
          tags={[{ tag: "gotcha", count: 9 }]}
          bots={[{ id: BOT, name: "Bartender" }]}
          teams={[]}
          shown={1}
          total={24}
        />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return { changes, unmount: () => act(async () => root.unmount()) };
};

test("the page shows only the bar and one chip per active filter", async () => {
  const page = await mount({ createdBy: BOT, tag: "gotcha" });
  const labels = [
    ...win.document.querySelectorAll(
      "ul[aria-label='Active filters'] button[aria-label^='Remove']",
    ),
  ].map((b) => b.getAttribute("aria-label"));
  expect(labels).toEqual(["Remove Tag: gotcha", "Remove Created by: Bartender"]);
  expect(win.document.body.textContent).toContain("1 of 24 items");
  expect(win.document.querySelectorAll("select").length).toBe(1);
  await page.unmount();
});

test("removing a chip takes that one value out of the address", async () => {
  const page = await mount({ createdBy: BOT, tag: "gotcha" });
  await press(win.document.querySelector("button[aria-label='Remove Created by: Bartender']"));
  expect(page.changes).toEqual([{ createdBy: undefined }]);
  await page.unmount();
});

test("the Filters button opens a drawer with every facet", async () => {
  const page = await mount({ createdBy: BOT });
  const open = [...win.document.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("Filters"),
  );
  await press(open);
  const dialog = win.document.querySelector("[role='dialog']");
  expect(dialog?.textContent).toContain("Created by");
  const created = dialog?.querySelector("input[type='hidden'][name='createdBy']") as unknown as
    | HTMLInputElement
    | undefined;
  expect(created?.value).toBe(BOT);
  expect(dialog?.textContent).toContain("Show 1 item");
  await page.unmount();
});

test("the bot filter lists each bot with what it is for", async () => {
  // The library builds `new Event("change")` from the global, and happy-dom only takes its own Event class.
  const realEvent = globalThis.Event;
  globalThis.Event = win.Event as unknown as typeof Event;
  const page = await mount({ by: "bot" });
  await press(
    [...win.document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Filters")),
  );
  const box = win.document.querySelector("[role='dialog'] [role='combobox']") as never;
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      (box as Element).dispatchEvent(
        new win.MouseEvent(type, { bubbles: true, button: 0 }) as unknown as Event,
      );
  });
  await settle();
  const shown = [...win.document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  expect(shown).toEqual(["BartenderSpecialist"]);
  globalThis.Event = realEvent;
  await page.unmount();
});

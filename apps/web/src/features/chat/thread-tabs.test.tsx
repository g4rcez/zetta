import { afterEach, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const { ThreadTabs } = await import("./thread-tabs");

const chat = (id: string, title: string, over: object = {}) => ({
  id,
  botId: "b1",
  title,
  updatedAt: "2026-11-07T10:00:00Z",
  ...over,
});
const first = chat("c1", "Plan the launch");
/** The bot's open chats, two to a page, so the last one is beyond page one. */
const openChats = [first, chat("c2", "Fix the build"), chat("c3", "Quarterly report")];
const archivedChats = [chat("a1", "Last year", { archived: true })];
const asked: string[] = [];
globalThis.fetch = (async (input: URL | Request | string) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname !== "/api/conversations") return Response.json({}, { status: 404 });
  asked.push(url.search);
  const q = (url.searchParams.get("q") ?? "").toLowerCase();
  const all = (url.searchParams.get("archived") ? archivedChats : openChats).filter((c) =>
    c.title.toLowerCase().includes(q),
  );
  const start = Number(url.searchParams.get("cursor") ?? 0);
  return Response.json({
    items: all.slice(start, start + 2),
    nextCursor: start + 2 < all.length ? String(start + 2) : null,
  });
}) as typeof fetch;

const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

const roots: { unmount: () => void }[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.innerHTML = "";
  asked.length = 0;
});

async function mount(props: Partial<Parameters<typeof ThreadTabs>[0]> = {}) {
  const onUpdate = mock(() => {});
  const onDelete = mock(() => {});
  const onOpen = mock(() => {});
  const onMove = mock(() => {});
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  roots.push(root);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <ThreadTabs
          current={first}
          botId="b1"
          chatId="c1"
          onOpen={onOpen}
          onNew={() => {}}
          onUpdate={onUpdate}
          onDelete={onDelete}
          onMove={onMove}
          {...props}
        />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return { host: host as unknown as Element, onUpdate, onDelete, onOpen, onMove };
}

const press = (el: unknown) =>
  act(async () => {
    const target = el as HTMLElement;
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      target.dispatchEvent(
        new win.MouseEvent(type, { bubbles: true, button: 0 }) as unknown as Event,
      );
  });
const byLabel = (label: string) =>
  win.document.querySelector(`[aria-label="${label}"]`) as unknown as HTMLElement;
const items = () => [...win.document.querySelectorAll('[role="menu"] [role="menuitem"]')];

test("the actions button opens a menu and an item runs its action", async () => {
  const { onUpdate } = await mount();
  const trigger = byLabel("Actions for Plan the launch");
  expect(win.document.querySelector('[role="menu"]')).toBeNull();
  await press(trigger);
  expect(win.document.querySelector('[role="menu"]')).not.toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.hasAttribute("data-open")).toBe(true);
  expect(items().map((i) => i.textContent?.trim())).toEqual([
    "Rename",
    "Archive",
    "Move to another bot",
    "Delete",
  ]);
  await press(items()[1]!);
  expect(onUpdate).toHaveBeenCalledWith(first, { archived: true });
  // Choosing an item closes the menu.
  expect(win.document.querySelector('[role="menu"]')).toBeNull();
});

test("Move to another bot asks the page to open its picker for this chat", async () => {
  const { onMove } = await mount();
  await press(byLabel("Actions for Plan the launch"));
  await press(items()[2]!);
  expect(onMove).toHaveBeenCalledWith(first);
});

test("Delete is the danger item and calls onDelete", async () => {
  const { onDelete } = await mount();
  await press(byLabel("Actions for Plan the launch"));
  const del = items()[3]! as unknown as HTMLElement;
  expect(del.className).toContain("danger");
  await press(del);
  expect(onDelete).toHaveBeenCalledWith(first);
});

test("Escape closes the menu", async () => {
  await mount();
  await press(byLabel("Actions for Plan the launch"));
  expect(win.document.querySelector('[role="menu"]')).not.toBeNull();
  await act(async () => {
    win.document.activeElement?.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(win.document.querySelector('[role="menu"]')).toBeNull();
});

test("the title opens the chat switcher with the search field focused, and a pick opens that chat", async () => {
  const { host, onOpen } = await mount();
  const trigger = host.querySelector("button[aria-expanded]") as unknown as HTMLElement;
  expect(trigger.textContent).toContain("Plan the launch");
  await press(trigger);
  const panel = win.document.querySelector('[role="dialog"][aria-label="Switch chat"]');
  expect(panel).not.toBeNull();
  const search = win.document.querySelector('[role="combobox"]') as unknown as HTMLElement;
  expect(win.document.activeElement).toBe(search as never);
  const options = [...win.document.querySelectorAll('[role="option"]')];
  expect(options.map((o) => o.textContent?.trim())).toEqual([
    "Plan the launch (open)",
    "Fix the build",
  ]);
  await press(options[1]!);
  expect(onOpen).toHaveBeenCalledWith("c2");
  // The panel fades out (library exit animation) and happy-dom does not finish that, so check the trigger, not the node.
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

const options = () =>
  [...win.document.querySelectorAll('[role="option"]')].map((o) => o.textContent?.trim());
const button = (text: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const openSwitcher = async (host: Element) => {
  await press(host.querySelector("button[aria-expanded]"));
  await settle();
};
const type = async (text: string) => {
  const input = win.document.querySelector('[role="combobox"]') as unknown as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(input, text);
    input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  // The server is asked once the typing pauses; React applies that when this `act` ends, then the answer needs another turn.
  await settle(320);
  await settle();
};

test("the switcher reads the bot's chats a page at a time", async () => {
  const { host } = await mount();
  await openSwitcher(host);
  expect(asked[0]).toBe("?botId=b1&kind=chat");
  expect(options()).toEqual(["Plan the launch (open)", "Fix the build"]);
  await press(button("Load more"));
  await settle();
  expect(options()).toEqual(["Plan the launch (open)", "Fix the build", "Quarterly report"]);
  expect(button("Load more")).toBeUndefined();
});

test("a search asks the server, so a chat beyond the first page is found", async () => {
  const { host, onOpen } = await mount();
  await openSwitcher(host);
  expect(options()).not.toContain("Quarterly report");
  await type("quarter");
  expect(asked.at(-1)).toBe("?botId=b1&kind=chat&q=quarter");
  expect(options()).toEqual(["Quarterly report"]);
  await press(win.document.querySelector('[role="option"]'));
  expect(onOpen).toHaveBeenCalledWith("c3");
});

test("an archived chat that is picked comes back and opens", async () => {
  const { host, onUpdate, onOpen } = await mount();
  await openSwitcher(host);
  await press(button("Archived"));
  await settle();
  expect(asked.at(-1)).toBe("?botId=b1&archived=true");
  expect(options()).toEqual(["Last year"]);
  await press(win.document.querySelector('[role="option"]'));
  expect(onUpdate).toHaveBeenCalledWith(archivedChats[0], { archived: false });
  expect(onOpen).toHaveBeenCalledWith("a1");
});

test("a chat the list does not hold has no favorite or actions button", async () => {
  await mount({ current: undefined, chatId: "routine-chat" });
  expect(byLabel("Actions for Plan the launch")).toBeNull();
});

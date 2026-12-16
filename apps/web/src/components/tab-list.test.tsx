import { afterEach, expect, mock, test } from "bun:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../features/skills/dom-env";

const win = setupDom();

const { TabList, tabId } = await import("./tab-list");

const OPTIONS = [
  { id: "one", label: "One" },
  { id: "two", label: "Two" },
  { id: "three", label: "Three" },
] as const;
type Id = (typeof OPTIONS)[number]["id"];

const roots: { unmount: () => void }[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.innerHTML = "";
});

function Harness({ start, onChange }: { start: Id; onChange: (id: Id) => void }) {
  const [value, setValue] = useState<Id>(start);
  return (
    <TabList
      label="Things"
      value={value}
      options={OPTIONS}
      onChange={(id) => {
        setValue(id);
        onChange(id);
      }}
      panelId="panel"
      className="flex"
      tabClassName={(active) => (active ? "on" : "off")}
    />
  );
}

async function mount(start: Id = "one") {
  const onChange = mock((_id: Id) => {});
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  roots.push(root);
  await act(async () => root.render(<Harness start={start} onChange={onChange} />));
  return { host: host as unknown as HTMLElement, onChange };
}
const tabs = (host: HTMLElement) =>
  [...host.querySelectorAll('[role="tab"]')] as unknown as HTMLButtonElement[];
const key = (el: Element, name: string) =>
  act(
    async () =>
      void el.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: name, bubbles: true }) as never,
      ),
  );

test("only the selected tab is a tab stop", async () => {
  const { host } = await mount("two");
  expect(tabs(host).map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
  expect(tabs(host).map((t) => t.getAttribute("aria-selected"))).toEqual([
    "false",
    "true",
    "false",
  ]);
});

test("the arrows move focus and select, wrapping at both ends; Home and End jump", async () => {
  const { host, onChange } = await mount("one");
  tabs(host)[0]!.focus();
  await key(tabs(host)[0]!, "ArrowRight");
  expect(onChange).toHaveBeenLastCalledWith("two");
  expect(win.document.activeElement).toBe(tabs(host)[1]!);
  expect(tabs(host).map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
  await key(tabs(host)[1]!, "End");
  expect(onChange).toHaveBeenLastCalledWith("three");
  expect(win.document.activeElement).toBe(tabs(host)[2]!);
  await key(tabs(host)[2]!, "ArrowRight");
  expect(onChange).toHaveBeenLastCalledWith("one");
  expect(win.document.activeElement).toBe(tabs(host)[0]!);
  await key(tabs(host)[0]!, "ArrowLeft");
  expect(onChange).toHaveBeenLastCalledWith("three");
  expect(win.document.activeElement).toBe(tabs(host)[2]!);
  await key(tabs(host)[2]!, "Home");
  expect(onChange).toHaveBeenLastCalledWith("one");
  expect(win.document.activeElement).toBe(tabs(host)[0]!);
});

test("each tab has its own id and points at the panel; the list is named", async () => {
  const { host } = await mount();
  const ids = tabs(host).map((t) => t.id);
  expect(new Set(ids).size).toBe(3);
  expect(ids).toEqual(OPTIONS.map((o) => tabId("panel", o.id)));
  for (const t of tabs(host)) expect(t.getAttribute("aria-controls")).toBe("panel");
  expect(host.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("Things");
});

test("a click selects the tab", async () => {
  const { host, onChange } = await mount();
  await act(
    async () =>
      void tabs(host)[2]!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  expect(onChange).toHaveBeenCalledWith("three");
});

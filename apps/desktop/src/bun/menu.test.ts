import { describe, expect, test } from "bun:test";
import { en } from "../i18n/en";
import { ptBR } from "../i18n/pt-BR";
import { applicationMenu, MENU_ACTIONS, menuAction, type MenuItem } from "./menu";

/** A `t` that reads a catalog by its dotted key, like the app's own. */
const reader = (catalog: Record<string, unknown>) => (key: string) => {
  const found = key
    .split(".")
    .reduce<unknown>((at, part) => (at as Record<string, unknown>)?.[part], catalog);
  if (typeof found !== "string") throw new Error(`no text for ${key}`);
  return found;
};

type Entry = Extract<MenuItem, { label: string }>;
const entries = (items: MenuItem[]): Entry[] =>
  items.flatMap((item) => ("label" in item ? [item, ...entries(item.submenu ?? [])] : []));

/** The standard Mac shortcuts of what a window and an app are expected to answer to. */
const STANDARD: [name: string, find: (e: Entry) => boolean, key: string][] = [
  ["Quit", (e) => e.action === MENU_ACTIONS.quit, "Command+Q"],
  ["Hide", (e) => e.role === "hide", "Command+H"],
  ["Hide Others", (e) => e.role === "hideOthers", "Command+Alt+H"],
  ["Servers", (e) => e.action === MENU_ACTIONS.servers, "Command+,"],
  ["Close window", (e) => e.role === "close", "Command+W"],
  ["Minimize", (e) => e.role === "minimize", "Command+M"],
  ["Cycle windows", (e) => e.role === "cycleThroughWindows", "Command+`"],
  ["Full screen", (e) => e.role === "toggleFullScreen", "Control+Command+F"],
  ["Undo", (e) => e.role === "undo", "Command+Z"],
  ["Redo", (e) => e.role === "redo", "Command+Shift+Z"],
  ["Cut", (e) => e.role === "cut", "Command+X"],
  ["Copy", (e) => e.role === "copy", "Command+C"],
  ["Paste", (e) => e.role === "paste", "Command+V"],
  ["Paste and match style", (e) => e.role === "pasteAndMatchStyle", "Command+Alt+Shift+V"],
  ["Select all", (e) => e.role === "selectAll", "Command+A"],
];

describe("the application menu", () => {
  const menu = applicationMenu(reader(en));
  const all = entries(menu);

  test("every standard command is there with its standard shortcut", () => {
    for (const [name, find, key] of STANDARD) {
      const entry = all.find(find);
      expect(entry, `${name} is missing`).toBeDefined();
      expect(entry!.accelerator, `${name} has no shortcut`).toBe(key);
    }
  });

  test("no shortcut is given to two commands", () => {
    const keys = all.flatMap((e) => (e.accelerator ? [e.accelerator] : []));
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("an item is either a role of the system or an action of the app, never both, never neither", () => {
    for (const e of all.filter((entry) => !entry.submenu))
      expect(Boolean(e.role) !== Boolean(e.action)).toBe(true);
  });

  test("the menus are the app's, Edit, View and Window, in that order", () => {
    expect(menu.map((m) => ("label" in m ? m.label : "-"))).toEqual([
      "Zetta",
      "Edit",
      "View",
      "Window",
    ]);
  });

  test("Portuguese labels every item, not only the menu names", () => {
    const pt = entries(applicationMenu(reader(ptBR)));
    expect(pt.length).toBe(all.length);
    const english = new Set(all.map((e) => e.label));
    // Words that are the same in both languages are fine; Cut, Copy, Paste and the like must not stay English.
    for (const word of ["Undo", "Redo", "Cut", "Copy", "Paste", "Select All", "Minimize", "Close"])
      expect(pt.some((e) => e.label === word)).toBe(false);
    expect(english.has("Copy")).toBe(true);
  });
});

describe("menuAction", () => {
  test("reads the action of a menu click, and nothing else", () => {
    expect(menuAction({ data: { action: MENU_ACTIONS.quit } })).toBe(MENU_ACTIONS.quit);
    expect(menuAction({ data: {} })).toBeUndefined();
    expect(menuAction({ data: { action: 3 } })).toBeUndefined();
    expect(menuAction(undefined)).toBeUndefined();
  });
});

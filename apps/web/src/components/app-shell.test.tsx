import { afterAll, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../features/skills/dom-env";

const win = setupDom();
// The router restores scroll on load; the test DOM has no `scrollTo`.
Object.assign(globalThis, { scrollTo: () => {} });
// The shell shows its sidebar from 768px up; a test flips this to see the phone layout.
let desktopScreen = true;
Object.assign(win, {
  matchMedia: (query: string) => ({
    matches: desktopScreen,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }),
});

let sidebarSide: "left" | "right" = "left";
let railMode: "expanded" | "collapsed" = "expanded";
let agentsState: "running" | "paused" = "running";
let roomOrder: string[] = [];
let navMode: "simple" | "full" = "full";
/** A bot-issue room in the fake workspace (`kind: "help"`), when a test wants one. */
let issueRoom = false;
const room = (id: string, title: string) => ({
  id,
  conversationId: `c-${id}`,
  title,
  goal: "",
  context: "",
  contextVersion: 1,
  status: "open",
  kind: "room",
  tainted: false,
  turnsUsed: 0,
  summary: "",
  version: 1,
  createdByBotId: null,
  teamId: null,
  originConversationId: null,
  originInbound: null,
  createdAt: "2026-11-01T10:00:00Z",
  updatedAt: "2026-11-01T10:00:00Z",
  members: [],
  queued: 0,
  running: false,
  awaitingApproval: false,
});
const blockedBot = {
  id: "bot-blocked",
  kind: "specialist",
  name: "Blocked Bot",
  canEdit: false,
  onboarded: false,
};
// The auth client keeps the first `fetch` it sees for the whole test process, and this file loads it before the others. So once this
// file is done the fake hands every request to whatever `fetch` the next file installed (or the real one), and cannot hijack it.
const realFetch = globalThis.fetch;
let finished = false;
afterAll(() => void (finished = true));
const fake = (async (input: URL | Request | string, init?: RequestInit) => {
  if (finished) return (globalThis.fetch === fake ? realFetch : globalThis.fetch)(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === "/api/preferences")
    return Response.json({
      preferences: {
        railMode,
        agentsState,
        sidebarSide,
        railWidth: 224,
        listWidth: 320,
        timeFormat: "24h",
        approvalMode: "hold",
        theme: null,
        primaryColor: null,
        botOrder: [],
        sidebarBots: [],
        roomOrder,
        navMode,
      },
    });
  if (url.pathname === "/api/discussions") {
    // The rooms and the Chief's help rooms are two lists, as the server's `kind` filter makes them.
    const items =
      url.searchParams.get("kind") === "help"
        ? issueRoom
          ? [{ ...room("r-h", "Help with Writer"), kind: "help" }]
          : []
        : [room("r-a", "Alpha"), room("r-b", "Beta")];
    return Response.json({ items, nextCursor: null });
  }
  if (url.pathname === "/api/discussions/summary")
    return Response.json({
      summary: { waiting: 0, busy: false, issues: issueRoom ? 1 : 0, teamIds: [] },
    });
  if (url.pathname === "/api/auth/get-session")
    return Response.json({
      session: { id: "s-1", userId: "u-1", expiresAt: "2099-01-01T00:00:00Z" },
      user: { id: "u-1", name: "Sam Rivera", email: "sam@example.invalid" },
    });
  // The list's first page does not hold the writer's chat: its row comes from the server's per-bot answer.
  if (url.pathname === "/api/conversations")
    return Response.json({ items: [], nextCursor: "more" });
  if (url.pathname === "/api/conversations/bots") {
    const latest = {
      id: "c-writer",
      botId: "bot-writer",
      title: "Launch post",
      updatedAt: "2026-11-01T10:00:00Z",
      preview: { role: "assistant", botId: "bot-writer", text: "The second draft is ready" },
    };
    return Response.json({ bots: { "bot-writer": { activeAt: latest.updatedAt, latest } } });
  }
  const answered = answerBots(url, [
    { id: "bot-writer", kind: "specialist", name: "Writer", canEdit: true, onboarded: true },
    blockedBot,
  ]);
  if (answered) return answered;
  return Response.json({ error: { code: "TEST", message: "offline" } }, { status: 500 });
}) as typeof fetch;
globalThis.fetch = fake;

async function mountShell(
  side: "left" | "right",
  state: { railMode?: typeof railMode; agentsState?: typeof agentsState } = {},
) {
  sidebarSide = side;
  railMode = state.railMode ?? "expanded";
  agentsState = state.agentsState ?? "running";
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ThemeProvider } = await import("../components/theme-provider");
  const { PreferencesProvider } = await import("../features/preferences/preferences");
  const { SidebarDataProvider } = await import("../features/chat/sidebar-data");
  const { AppShell } = await import("./app-shell");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <ThemeProvider attribute="class" defaultTheme="light">
            <PreferencesProvider>
              <SidebarDataProvider>
                <AppShell>
                  <p>page</p>
                </AppShell>
              </SidebarDataProvider>
            </PreferencesProvider>
          </ThemeProvider>
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await act(async () => void (await new Promise((r) => setTimeout(r, 80))));
  return { host, unmount: () => act(async () => root.unmount()) };
}

test("the sidebar is laid out on the left by default, with its resize handle on its right edge", async () => {
  const { host, unmount } = await mountShell("left");
  const frame = host.querySelector("aside")!.parentElement!;
  expect(frame.className).toContain("md:flex-row");
  expect(frame.className).not.toContain("md:flex-row-reverse");
  expect(host.querySelector("main")!.className).toContain("md:mr-2");
  const handle = host.querySelector('[role="separator"]')!;
  expect(handle.className).toContain("right-0");
  expect(handle.className).not.toContain("left-0");
  await unmount();
});

test("on the right the frame is reversed, the panel keeps its gap, and the resize handle moves to the left edge", async () => {
  const { host, unmount } = await mountShell("right");
  const aside = host.querySelector("aside")!;
  // Still first in the DOM, so the tab order and screen readers do not change.
  expect(aside.nextElementSibling?.tagName).toBe("MAIN");
  expect(aside.parentElement!.className).toContain("md:flex-row-reverse");
  const main = host.querySelector("main")!;
  expect(main.className).toContain("md:ml-2");
  expect(main.className).not.toContain("md:mr-2");
  const handle = host.querySelector('[role="separator"]')!;
  expect(handle.className).toContain("left-0");
  expect(handle.className).not.toContain("right-0");
  await unmount();
});

const popup = () => win.document.querySelector('[role="tooltip"]');
test("in the collapsed sidebar, a bot you cannot open still shows its name when you point at it", async () => {
  const { host, unmount } = await mountShell("left", { railMode: "collapsed" });
  const button = host.querySelector('aside [aria-label="Bots"] button[disabled]')!;
  expect(button.hasAttribute("disabled")).toBe(true);
  // A browser sends no mouse event to a disabled button, so the pointer reaches the element that wraps it.
  await act(async () => {
    const wrapper = button.parentElement!;
    for (const type of ["pointerover", "pointerenter", "pointermove"])
      wrapper.dispatchEvent(
        new win.PointerEvent(type, { pointerType: "mouse", bubbles: type !== "pointerenter" }),
      );
    for (const type of ["mouseover", "mouseenter", "mousemove"])
      wrapper.dispatchEvent(new win.MouseEvent(type, { bubbles: type !== "mouseenter" }));
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 400))));
  expect(popup()?.textContent).toBe("Blocked Bot");
  await unmount();
});

const press = (el: unknown) =>
  act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      (el as Element).dispatchEvent(
        new win.MouseEvent(type, { bubbles: true, button: 0 }) as unknown as Event,
      );
  });

const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const tab = (host: Element, name: "bots" | "rooms") =>
  host.querySelector(`aside [role="tab"][data-tab="${name}"]`)!;
const menuItems = () =>
  [...win.document.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent?.trim());

test("the sidebar is the bots, with no page links: the last message and its time sit under each name", async () => {
  const { host, unmount } = await mountShell("left");
  const aside = host.querySelector("aside")!;
  expect(tab(host, "bots").getAttribute("aria-selected")).toBe("true");
  const writer = [...aside.querySelectorAll("button[data-chat-row]")].find((b) =>
    b.textContent?.includes("Writer"),
  )!;
  expect(writer.textContent).toContain("The second draft is ready");
  expect(writer.textContent).toMatch(/ago|now|yesterday|in /);
  // The only links are the logo and the Inbox bell: every other page waits inside "All pages".
  const links = [...aside.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  expect(links).toEqual(["/", "/catch-up"]);
  await unmount();
});

test("the Rooms tab lists rooms in the saved order, each with its own menu", async () => {
  roomOrder = ["r-b", "r-a"];
  try {
    const { host, unmount } = await mountShell("left");
    await press(tab(host, "rooms"));
    // The tab reads its own list when it opens.
    await settle();
    const labels = [...host.querySelectorAll('aside section[aria-label="Rooms"] li a[title]')].map(
      (a) => a.getAttribute("title"),
    );
    expect(labels).toEqual(["Beta", "Alpha"]);
    for (const name of ["Beta", "Alpha"])
      expect(host.querySelector(`button[aria-label="Actions for ${name}"]`)).not.toBeNull();
    expect(host.querySelector('aside section[aria-label="Bots"]')).toBeNull();
    await unmount();
  } finally {
    roomOrder = [];
  }
});

test("left and right arrows move between the Bots and Rooms tabs", async () => {
  const { host, unmount } = await mountShell("left");
  await act(async () => (tab(host, "bots") as unknown as HTMLElement).focus());
  for (const expected of ["rooms", "bots"] as const) {
    await act(async () => {
      win.document.activeElement?.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }) as unknown as Event,
      );
    });
    expect(tab(host, expected).getAttribute("aria-selected")).toBe("true");
    expect(win.document.activeElement).toBe(tab(host, expected) as never);
  }
  await unmount();
});

test("bot issues are listed under the rooms, closed until opened", async () => {
  issueRoom = true;
  try {
    const { host, unmount } = await mountShell("left");
    await press(tab(host, "rooms"));
    const section = host.querySelector('aside section[aria-label="Bot issues"]')!;
    expect(section.textContent).not.toContain("Help with Writer");
    await press(section.querySelector("button[aria-expanded]"));
    // The issues are read when the section opens.
    await settle();
    expect(section.textContent).toContain("Help with Writer");
    await unmount();
  } finally {
    issueRoom = false;
  }
});

const typeSearch = async (host: Element, text: string) => {
  const input = host.querySelector('aside input[type="search"]') as unknown as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(input, text);
    input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  // The count is announced after a short pause.
  await settle(350);
};

test("the search filters the open list, says how many matched, and offers the whole app when nothing does", async () => {
  const { host, unmount } = await mountShell("left");
  const said = () => host.querySelector('aside p[role="status"]')!.textContent;
  await typeSearch(host, "writ");
  const rows = () => [...host.querySelectorAll("aside button[data-chat-row]")];
  expect(rows()).toHaveLength(1);
  expect(said()).toBe("1 match");
  await typeSearch(host, "zzz");
  expect(rows()).toHaveLength(0);
  expect(said()).toBe("No matches");
  expect(host.querySelector("aside")!.textContent).toContain("Search everything");
  await unmount();
});

const openPages = async (host: Element) => {
  const trigger = [...host.querySelectorAll("aside button")].find(
    (b) => b.textContent?.trim() === "All pages" || b.getAttribute("aria-label") === "All pages",
  )!;
  await press(trigger);
  await settle();
  return win.document.querySelector('nav[aria-label="All pages"]')!;
};
const PAGES = {
  Work: ["Tasks", "Projects", "Reviews", "Client portals", "Routines", "Calendar"],
  People: ["Bots", "Teams", "Organization", "People"],
  Knowledge: ["Memory", "Skills", "Lessons", "Artifacts", "Drive"],
  Tools: ["Plugins", "Apps", "Connected apps", "Mail", "AI limits", "Usage"],
  Build: ["Studio", "Playground", "Computer", "Canvas"],
};

test('"All pages" holds every other destination once, by group; Simple navigation leaves Build out', async () => {
  for (const mode of ["full", "simple"] as const) {
    navMode = mode;
    const { host, unmount } = await mountShell("left");
    expect(win.document.querySelector('nav[aria-label="All pages"]')).toBeNull();
    const pages = await openPages(host);
    const groups = [...pages.querySelectorAll("h3")].map((h) => [
      h.textContent,
      [...pages.querySelectorAll(`ul[aria-labelledby="${h.id}"] a`)].map((a) => a.textContent),
    ]);
    const expected = Object.entries(PAGES).filter(([g]) => mode === "full" || g !== "Build");
    expect(groups).toEqual(expected);
    await unmount();
  }
  navMode = "full";
});

test("the footer button collapses the sidebar and opens it again; the account menu pauses the agents", async () => {
  const { host, unmount } = await mountShell("left");
  const account = [...host.querySelectorAll("aside button")].find((b) =>
    b.textContent?.includes("account menu"),
  )!;
  await press(account);
  expect(menuItems()).toContain("Pause agents");
  expect(menuItems()).not.toContain("Collapse sidebar");
  await press(account);
  const fold = (label: string) => host.querySelector(`aside button[aria-label="${label}"]`)!;
  // Nothing moves until the fold button is pressed: not on load, not while the edge is dragged.
  const aside = host.querySelector("aside")!;
  expect(aside.classList.contains("sidebar-folding")).toBe(false);
  await press(fold("Collapse sidebar"));
  expect(aside.classList.contains("sidebar-folding")).toBe(true);
  await settle();
  expect(host.querySelector('aside [role="tab"]')).toBeNull();
  await press(fold("Expand sidebar"));
  await settle();
  expect(host.querySelector('aside [role="tab"]')).not.toBeNull();
  await unmount();
});

test("the collapsed rail keeps the Inbox, the bots, Rooms, All pages and the way back", async () => {
  const { host, unmount } = await mountShell("left", { railMode: "collapsed" });
  const aside = host.querySelector("aside")!;
  expect(aside.querySelector('a[href="/catch-up"]')).not.toBeNull();
  expect(aside.querySelector('[aria-label="Bots"]')).not.toBeNull();
  expect(aside.querySelector('a[href="/rooms"]')).not.toBeNull();
  expect(aside.querySelector('button[aria-label="Expand sidebar"]')).not.toBeNull();
  expect(aside.querySelector('[role="tab"]')).toBeNull();
  const pages = await openPages(host);
  expect(pages.querySelectorAll("a").length).toBeGreaterThan(10);
  await unmount();
});

test("the logo link is named Zetta overview", async () => {
  const { host, unmount } = await mountShell("left");
  const logo = host.querySelector('aside a[href="/"]')!;
  expect(logo.getAttribute("aria-label")).toBe("Zetta overview");
  expect(host.querySelector('aside [aria-label="Zetta home"]')).toBeNull();
  await unmount();
});

const opener = (host: Element) =>
  host.querySelector('header button[aria-label="Open navigation"]')!;

const modalSurface = () => win.document.querySelector('[data-component="modal"]');

test("on a phone the sidebar opens in the library Modal drawer, and nowhere else", async () => {
  desktopScreen = false;
  try {
    const { host, unmount } = await mountShell("left");
    // Closed: the top bar is there, the sidebar is not mounted at all.
    expect(host.querySelector("header")).not.toBeNull();
    expect(win.document.querySelector("aside")).toBeNull();
    expect(modalSurface()).toBeNull();
    expect(opener(host).getAttribute("aria-expanded")).toBe("false");
    await press(opener(host));
    await settle(400);
    const surface = modalSurface()!;
    expect(surface).not.toBeNull();
    // The Modal is the one dialog: named, modal, and it holds the whole sidebar (bots tab included).
    expect(surface.getAttribute("role")).toBe("dialog");
    expect(surface.getAttribute("aria-modal")).toBe("true");
    expect(surface.getAttribute("aria-label")).toBe("Navigation");
    expect(win.document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(surface.querySelector("aside")).not.toBeNull();
    expect(surface.querySelector('aside [role="tab"][data-tab="bots"]')).not.toBeNull();
    // A phone sidebar has no resize handle and no fold button.
    expect(surface.querySelector('[role="separator"]')).toBeNull();
    expect(surface.querySelector('button[aria-label="Collapse sidebar"]')).toBeNull();
    expect(opener(host).getAttribute("aria-expanded")).toBe("true");
    await unmount();
  } finally {
    desktopScreen = true;
  }
});

test("on a phone the Modal drawer slides in from the sidebar side", async () => {
  desktopScreen = false;
  try {
    for (const side of ["left", "right"] as const) {
      const { host, unmount } = await mountShell(side);
      await press(opener(host));
      await settle(400);
      expect(modalSurface()!.className).toContain(`__modal--position-${side}`);
      await unmount();
    }
  } finally {
    desktopScreen = true;
  }
});

test("on a phone Escape and a tap outside both ask the Modal to close", async () => {
  desktopScreen = false;
  try {
    const { host, unmount } = await mountShell("left");
    // The drawer slides out before it leaves the DOM, which the test DOM does not finish: the opener holds the state.
    await press(opener(host));
    await settle(400);
    expect(opener(host).getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      win.document.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event,
      );
    });
    expect(opener(host).getAttribute("aria-expanded")).toBe("false");
    await press(opener(host));
    await settle(400);
    expect(opener(host).getAttribute("aria-expanded")).toBe("true");
    await press(win.document.querySelector('[data-component="overlay"]'));
    await settle();
    expect(opener(host).getAttribute("aria-expanded")).toBe("false");
    await unmount();
  } finally {
    desktopScreen = true;
  }
});

test("the phone sidebar is the library Modal, not a hand-made overlay", async () => {
  const { readFileSync } = await import("node:fs");
  const shell = readFileSync(new URL("./app-shell.tsx", import.meta.url), "utf8");
  expect(shell).toContain('import { Modal } from "@g4rcez/components/modal"');
  expect(shell).toMatch(/<Modal[\s\S]*type="drawer"[\s\S]*forceType[\s\S]*<AppSidebar mobile/);
  // No second overlay, portal or dialog of its own.
  expect(shell).not.toMatch(/createPortal|<dialog|role="dialog"|fixed inset-0/);
});

test("the sidebar never animates height, and its loading rows hold still under reduced motion", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const sidebar = read("./app-sidebar.tsx");
  expect(sidebar).not.toContain("motion/react");
  expect(sidebar).not.toMatch(/height:\s*(0|"auto")/);
  expect(read("./mode-toggle.tsx")).not.toContain("transition-all");
  expect(read("../features/chat/sidebar-bots.tsx")).toContain("animate-pulse");
  expect(read("../features/chat/sidebar-bots.tsx")).toContain("motion-reduce:animate-none");
});

test("the phone's menu button is a thumb-sized target with a large icon", async () => {
  const shell = await Bun.file(new URL("./app-shell.tsx", import.meta.url)).text();
  expect(shell).toMatch(
    /aria-label=\{t\("nav\.open"\)\}[\s\S]{0,300}cn\(railRow, "size-11"\)[\s\S]{0,80}<ListIcon className="size-6"/,
  );
});

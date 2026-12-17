import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { DriveSearch } from "./drive-search";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const ME = "user-me";
const node = (n: number, more: Record<string, unknown> = {}) => ({
  id: `0190aaaa-0000-7000-8000-00000000000${n}`,
  parentId: null,
  kind: "file",
  format: "file",
  name: `file-${n}.txt`,
  ownerUserId: ME,
  ownerName: "Me",
  visibility: "private",
  sizeBytes: 2048,
  mimeType: "text/plain",
  artifactKind: "text",
  deletedAt: null,
  createdAt: "2026-12-15T09:00:00.000Z",
  updatedAt: new Date().toISOString(),
  ...more,
});
let items: ReturnType<typeof node>[] = [];
let failWith: { status: number; code: string } | undefined;
const requests: { method: string; path: string; search: string; body: unknown }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push({
    method: init?.method ?? "GET",
    path: url.pathname,
    search: url.search,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
  });
  if (url.pathname === "/api/auth/get-session")
    return Response.json({
      user: { id: ME, name: "Me", email: "me@example.invalid" },
      session: {},
    });
  if (failWith && (init?.method ?? "GET") !== "GET")
    return Response.json(
      { error: { code: failWith.code, message: "server words" } },
      { status: failWith.status },
    );
  if (url.pathname === "/api/drive") return Response.json({ items, nextCursor: null });
  if (/^\/api\/drive\/[^/]+$/.test(url.pathname) && (init?.method ?? "GET") === "GET")
    return Response.json({
      node: items[0] ?? node(9, { kind: "folder", name: "Docs" }),
      path: [],
      people: [],
    });
  return Response.json({ ok: true, node: items[0] ?? {}, count: 1 });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  items = [];
  failWith = undefined;
});
const settle = (ms = 120) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
/** Waits for what a click starts to be seen, however loaded the machine is, instead of for a fixed time. */
const until = async (done: () => boolean) => {
  for (let i = 0; i < 60 && !done(); i++) await settle(50);
};
/** Clicks a control once it is there (the buttons of what is the person's own appear when their session is known). */
const press = async (label: string) => {
  await until(() => Boolean(button(label)));
  await act(async () => void button(label)!.click());
};
const asked = (method: string, ends: string) => () =>
  requests.some((r) => r.method === method && r.path.endsWith(ends));
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;

async function mount(
  search: DriveSearch = {},
  setSearch: (s: DriveSearch, how: string) => void = () => {},
) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { DrivePage } = await import("./drive-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <DrivePage search={search} setSearch={setSearch} viewerId={ME} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle(250);
  mounted.push(() => act(async () => root.unmount()));
}

describe("Drive", () => {
  test("a folder is a link into it, a file opens in a new tab, and each says its size and who shares it", async () => {
    items = [
      node(1, {
        kind: "folder",
        name: "Reports",
        sizeBytes: 0,
        artifactKind: null,
        mimeType: null,
      }),
      node(2, { visibility: "workspace" }),
    ];
    await mount();
    const links = [...win.document.querySelectorAll("a")];
    const folder = links.find((a) => a.textContent === "Reports")!;
    expect(folder.getAttribute("href")).toContain("folder=0190aaaa-0000-7000-8000-000000000001");
    const file = links.find((a) => a.textContent === "file-2.txt")!;
    expect(file.getAttribute("target")).toBe("_blank");
    expect(file.getAttribute("rel")).toBe("noopener noreferrer");
    expect(file.getAttribute("href")).toContain(
      "/api/drive/0190aaaa-0000-7000-8000-000000000002/content",
    );
    expect(text()).toContain("2.0 KB");
    expect(text()).toContain("Workspace");
  });

  test("the folder and the search come from the address, and the list is asked with them", async () => {
    items = [node(1)];
    await mount({ folder: "0190aaaa-0000-7000-8000-000000000009", q: "plan" });
    const asked = requests.find((r) => r.path === "/api/drive")!;
    expect(asked.search).toContain("parent=0190aaaa-0000-7000-8000-000000000009");
    expect(asked.search).toContain("q=plan");
  });

  test("what is someone else's can be opened but not changed, and says whose it is", async () => {
    items = [node(1, { ownerUserId: "other", ownerName: "Ana", visibility: "workspace" })];
    await mount();
    expect(text()).toContain("Ana");
    expect(button("Rename file-1.txt")).toBeUndefined();
    expect(button("Delete file-1.txt")).toBeUndefined();
  });

  test("delete moves a file to the trash, and the trash view offers restore and delete forever", async () => {
    items = [node(1)];
    await mount();
    await press("Delete file-1.txt");
    await until(asked("DELETE", "0190aaaa-0000-7000-8000-000000000001"));
    expect(asked("DELETE", "0190aaaa-0000-7000-8000-000000000001")()).toBe(true);
    await mount({ trash: "1" });
    expect(text()).toContain("Deleted files and folders wait here");
    await press("Restore file-1.txt");
    await until(asked("POST", "/restore"));
    expect(asked("POST", "/restore")()).toBe(true);
    await press("Delete forever file-1.txt");
    await until(asked("DELETE", "/purge"));
    expect(asked("DELETE", "/purge")()).toBe(true);
  });

  test("rename sends the new name, and a name that is taken is said in plain words", async () => {
    items = [node(1)];
    await mount();
    await press("Rename file-1.txt");
    await until(() => Boolean(win.document.querySelector('input[name="name"]')));
    const input = win.document.querySelector<HTMLInputElement>('input[name="name"]')!;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "renamed.txt");
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    failWith = { status: 409, code: "NAME_TAKEN" };
    await press("Rename");
    await until(() => text().includes("There is already something"));
    expect(requests.find((r) => r.method === "PATCH")?.body).toEqual({ name: "renamed.txt" });
    expect(text()).toContain("There is already something with that name in this folder.");
  });

  test("a new folder is made in the open folder", async () => {
    items = [];
    await mount({ folder: "0190aaaa-0000-7000-8000-000000000009" });
    await press("New folder");
    await until(() => Boolean(win.document.querySelector('input[name="name"]')));
    const input = win.document.querySelector<HTMLInputElement>('input[name="name"]')!;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "Reports");
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    await press("Make folder");
    await until(() => requests.some((r) => r.path === "/api/drive/folders"));
    expect(requests.find((r) => r.path === "/api/drive/folders")?.body).toEqual({
      parentId: "0190aaaa-0000-7000-8000-000000000009",
      name: "Reports",
    });
  });

  test("the trash button writes to the address, and an empty folder says so", async () => {
    const seen: [DriveSearch, string][] = [];
    await mount({}, (s, how) => void seen.push([s, how]));
    expect(text()).toContain("Nothing here yet.");
    await press("Trash");
    expect(seen.at(-1)).toEqual([{ trash: "1" }, "push"]);
  });

  test("a failing list says it could not load", async () => {
    items = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.pathname === "/api/drive"
        ? Response.json({ error: { code: "UNAVAILABLE", message: "x" } }, { status: 500 })
        : real(input, init);
    }) as typeof fetch;
    try {
      await mount();
      expect(text()).toContain("Could not load the drive.");
    } finally {
      globalThis.fetch = real;
    }
  });

  test("a document is a link to its own page and says what it is; a text file offers to become one", async () => {
    items = [
      node(1, { format: "document", name: "Plan.md", artifactKind: "markdown" }),
      node(2, { name: "notes.md", artifactKind: "markdown" }),
      node(3, { name: "photo.png", artifactKind: "image", mimeType: "image/png" }),
    ];
    await mount();
    const doc = [...win.document.querySelectorAll("a")].find((a) => a.textContent === "Plan.md")!;
    expect(doc.getAttribute("href")).toBe("/drive/doc/0190aaaa-0000-7000-8000-000000000001");
    expect(doc.getAttribute("target")).toBeNull();
    expect(text()).toContain("Document");
    // Only a text file of the person's is offered; a picture and an existing document are not.
    expect(button("Edit together notes.md")).toBeDefined();
    expect(button("Edit together Plan.md")).toBeUndefined();
    expect(button("Edit together photo.png")).toBeUndefined();
    await press("Edit together notes.md");
    await until(asked("POST", "/0190aaaa-0000-7000-8000-000000000002/doc"));
    expect(asked("POST", "/0190aaaa-0000-7000-8000-000000000002/doc")()).toBe(true);
  });

  test("a new document is made in the open folder with a name, and the person lands in it", async () => {
    items = [];
    await mount({ folder: "0190aaaa-0000-7000-8000-000000000009" });
    await press("New document");
    await until(() => Boolean(win.document.querySelector('input[name="name"]')));
    const input = win.document.querySelector<HTMLInputElement>('input[name="name"]')!;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "Meeting notes");
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    await press("Create document");
    await until(() => requests.some((r) => r.path === "/api/drive/docs"));
    expect(requests.find((r) => r.path === "/api/drive/docs")?.body).toEqual({
      parentId: "0190aaaa-0000-7000-8000-000000000009",
      name: "Meeting notes",
    });
  });
});

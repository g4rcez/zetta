import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DOC_TEXT } from "@zetta/core/drive-doc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
const realSocket = globalThis.WebSocket;

const ID = "0190aaaa-0000-7000-8000-000000000001";
const ME = "user-me";
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

/** The server's side of the socket, driven by the test. */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { t: string; u?: string; a?: string }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.readyState = 3;
  }
  say(m: object) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}
globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
afterAll(() => {
  globalThis.Event = realEvent;
  globalThis.WebSocket = realSocket;
});

let role: "edit" | "read" = "edit";
const node = {
  id: ID,
  parentId: null,
  kind: "file",
  format: "document",
  name: "Plan.md",
  ownerUserId: "other",
  ownerName: "Ana",
  visibility: "people",
  sizeBytes: 5,
  mimeType: "text/markdown",
  artifactKind: "markdown",
  deletedAt: null,
  createdAt: "2026-12-15T09:00:00.000Z",
  updatedAt: "2026-12-15T09:00:00.000Z",
};
const requests: { method: string; path: string }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push({ method: init?.method ?? "GET", path: url.pathname });
  if (url.pathname === "/api/auth/get-session")
    return Response.json({
      user: { id: ME, name: "Me", email: "me@example.invalid" },
      session: {},
    });
  if (url.pathname === `/api/drive/${ID}/doc`) return Response.json({ node, role });
  if (url.pathname === `/api/drive/${ID}/doc/revisions`)
    return Response.json({
      items: [
        { number: 2, createdAt: new Date().toISOString(), bytes: 10, authorName: "Ana" },
        { number: 1, createdAt: new Date().toISOString(), bytes: 5, authorName: null },
      ],
      nextCursor: null,
    });
  if (url.pathname === `/api/drive/${ID}`) return Response.json({ node, path: [], people: [] });
  return Response.json({ ok: true });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  FakeSocket.all = [];
  role = "edit";
});
const settle = (ms = 100) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const until = async (done: () => boolean) => {
  for (let i = 0; i < 60 && !done(); i++) await settle(50);
};
const text = () => win.document.body.textContent ?? "";

async function mount() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { DocPage } = await import("./doc-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <DocPage nodeId={ID} viewer={{ id: ME, name: "Me" }} />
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
  mounted.push(() => act(async () => root.unmount()));
  await until(() => FakeSocket.all.length > 0);
}
const server = new Y.Doc();
server.getText(DOC_TEXT).insert(0, "# Plan\nfirst line");
const state = () => b64(Y.encodeStateAsUpdate(server));
const hello = (r: "edit" | "read" = "edit") => ({
  t: "hello",
  self: "me",
  role: r,
  seq: 1,
  state: state(),
});

describe("a document page", () => {
  test("opens the socket for the document, and shows the text once the server sent it", async () => {
    await mount();
    const socket = FakeSocket.all[0]!;
    expect(socket.url).toContain(`/api/drive/${ID}/doc/live`);
    expect(socket.url.startsWith("ws")).toBe(true);
    expect(text()).not.toContain("first line");
    socket.say(hello());
    await until(() => text().includes("first line"));
    expect(text()).toContain("# Plan");
    expect(text()).toContain("Plan.md");
    expect(text()).toContain("Edited together");
    // The editor is not read only.
    expect(win.document.querySelector('[contenteditable="true"]')).not.toBeNull();
  });

  test("what someone else types shows up in the editor as it arrives", async () => {
    await mount();
    const socket = FakeSocket.all[0]!;
    socket.say(hello());
    await until(() => text().includes("first line"));
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(server));
    const before = Y.encodeStateVector(theirs);
    theirs.getText(DOC_TEXT).insert(0, "(live) ");
    socket.say({ t: "update", u: b64(Y.encodeStateAsUpdate(theirs, before)), from: "other" });
    await until(() => text().includes("(live) # Plan"));
    expect(text()).toContain("(live) # Plan");
  });

  test("a reader sees the text, is told it is read only, and has no way to type", async () => {
    role = "read";
    await mount();
    FakeSocket.all[0]!.say(hello("read"));
    await until(() => text().includes("first line"));
    expect(text()).toContain("Read only");
    expect(win.document.querySelector('[contenteditable="true"]')).toBeNull();
  });

  test("the people there are listed by name, from where they are", async () => {
    await mount();
    const socket = FakeSocket.all[0]!;
    socket.say(hello());
    await until(() => text().includes("first line"));
    const other = new Y.Doc();
    const aware = new Awareness(other);
    aware.setLocalStateField("user", { name: "Bo", color: "#1c7ed6", colorLight: "#1c7ed633" });
    socket.say({ t: "aware", a: b64(encodeAwarenessUpdate(aware, [other.clientID])), from: "bo" });
    await until(() => text().includes("Bo"));
    expect(text()).toContain("Here now:");
    expect(text()).toContain("Bo");
  });

  test("a document that is not available says so, and a person closed out is told", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.pathname === `/api/drive/${ID}/doc`
        ? Response.json({ error: { code: "NOT_FOUND", message: "x" } }, { status: 404 })
        : real(input, init);
    }) as typeof fetch;
    try {
      await mount();
      await until(() => text().includes("not available to you"));
      expect(text()).toContain("This document is not available to you.");
    } finally {
      globalThis.fetch = real;
    }
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  });

  test("history lists the kept texts, and an editor can put one back", async () => {
    await mount();
    FakeSocket.all[0]!.say(hello());
    await until(() => text().includes("first line"));
    await act(async () => {
      [...win.document.querySelectorAll("button")]
        .find((b) => b.textContent?.includes("History"))!
        .click();
    });
    await until(() => text().includes("Version 2"));
    expect(text()).toContain("Version 1");
    expect(text()).toContain("edited together");
    await act(async () => {
      [...win.document.querySelectorAll("button")]
        .find((b) => b.textContent?.startsWith("Put it back"))!
        .click();
    });
    await until(() => requests.some((r) => r.method === "POST" && r.path.endsWith("/restore")));
    expect(
      requests.some((r) => r.method === "POST" && r.path.endsWith("/doc/revisions/2/restore")),
    ).toBe(true);
  });
});

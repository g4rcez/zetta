import { afterEach, expect, test } from "bun:test";
import { waitFor } from "@zetta/core/wait-for";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CanvasClientMessage, CanvasServerMessage } from "@zetta/core/canvas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, {
  scrollTo: () => {},
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  DOMMatrixReadOnly: class {
    m22 = 1;
  },
});

const CANVAS = "01a1ce15-6b98-7fa6-a72d-0885e1cc5201";
const NODE = "01a1ce15-6b98-7fa6-a72d-0885e1cc5202";
const presence = (selected: string[]): CanvasServerMessage => ({
  type: "presence",
  people: [
    {
      connId: "c1",
      userId: "me",
      name: "Me",
      color: "#000000",
      role: "owner",
      cursor: null,
      selected,
      editing: null,
    },
  ],
});
const hello: CanvasServerMessage = { type: "hello", self: "c1", role: "owner", seq: 0 } as never;

/** The board's socket, answering a selection the way the server does: with everyone's presence, the sender's too. */
let socket: FakeSocket;
class FakeSocket {
  readyState = 1;
  sent: CanvasClientMessage[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() {
    setTimeout(() => {
      this.onopen?.();
      this.say(hello);
      this.say(presence([]));
    }, 5);
  }
  say(message: CanvasServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  send(data: string) {
    const message = JSON.parse(data) as CanvasClientMessage;
    this.sent.push(message);
    if (message.type === "select") setTimeout(() => this.say(presence(message.ids)), 5);
  }
  close() {}
}
const selections = () => socket.sent.filter((m) => m.type === "select");

globalThis.WebSocket = function open() {
  return (socket = new FakeSocket());
} as never;
globalThis.fetch = (async (input: URL | string) =>
  new URL(String(input)).pathname === `/api/canvases/${CANVAS}`
    ? Response.json({
        canvas: { id: CANVAS, title: "Plan", seq: 0, visibility: "private", ownerUserId: "me" },
        role: "owner",
        nodes: [],
        edges: [],
      })
    : Response.json({ items: [], nextCursor: null })) as typeof fetch;

const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const mounted: (() => unknown)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
});
async function mount(node: ReactNode, ready: string) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  mounted.push(() => act(async () => root.unmount()));
  await act(async () => void (await waitFor(() => host.querySelector(ready))));
  return host as unknown as HTMLElement;
}

test("a board nobody touches sends nothing: hearing who is there does not send the selection again", async () => {
  const { CanvasBoardPage } = await import("./canvas-board");
  const host = await mount(<CanvasBoardPage canvasId={CANVAS} />, ".react-flow");
  expect(host.querySelector(".react-flow")).not.toBeNull();
  // The board says once, as it opens, that nothing is selected.
  await act(async () => void (await waitFor(() => selections().length)));
  socket.sent = [];
  socket.say(presence([]));
  await wait(300); // fixed wait on purpose: nothing happens
  expect(selections()).toEqual([]);
});

test("after a reconnect the others are told again what is selected here", async () => {
  const { useCanvas } = await import("./use-canvas");
  function Selecting() {
    const canvas = useCanvas(CANVAS);
    return <button onClick={() => canvas.send({ type: "select", ids: [NODE] })}>pick</button>;
  }
  const host = await mount(<Selecting />, "button");
  await act(async () => host.querySelector("button")!.click());
  socket.sent = [];
  // A new connection starts with nobody selecting anything.
  await act(async () => socket.say(hello));
  expect(selections()).toEqual([{ type: "select", ids: [NODE] }]);
});

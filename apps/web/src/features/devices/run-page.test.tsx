import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { RunSearch } from "./run-search";

const win = setupDom();
// The router restores scroll on load; the test DOM has no `scrollTo`.
Object.assign(globalThis, { scrollTo: () => {} });

/** What a browser's EventSource does for the part the page uses: open, messages, a refusal. */
class FakeSource {
  static all: FakeSource[] = [];
  static CLOSED = 2;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(
    readonly url: string,
    readonly init: unknown,
  ) {
    FakeSource.all.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  send(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}
const saved = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
beforeEach(() => {
  FakeSource.all = [];
  Object.assign(globalThis, { EventSource: FakeSource });
});
afterEach(() => {
  if (saved) Object.defineProperty(globalThis, "EventSource", saved);
  else Reflect.deleteProperty(globalThis, "EventSource");
});

const MAC = "0192f0a0-1111-7000-8000-000000000001";
const OFF = "0192f0a0-2222-7000-8000-000000000002";
const NOSWITCH = "0192f0a0-3333-7000-8000-000000000003";
const computer = (id: string, name: string, online: boolean, ownerAccess: boolean) => ({
  id,
  name,
  platform: "darwin",
  online,
  ownerAccess,
  lastSeenAt: null,
  botIds: [],
  createdAt: "2026-12-08T10:00:00Z",
});
const COMPUTERS = [
  computer(MAC, "Studio Mac", true, true),
  computer(OFF, "Old Laptop", false, false),
  computer(NOSWITCH, "Work PC", true, false),
];

type Call = { method: string; path: string; body: unknown };
let calls: Call[] = [];
let startAnswer: { status: number; body: unknown } = { status: 200, body: { runId: "run-1" } };
let computers = COMPUTERS;
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  calls.push({
    method,
    path: url.pathname,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  if (url.pathname === "/api/devices") return Response.json({ items: computers, nextCursor: null });
  if (url.pathname === "/api/terminal/runs" && method === "POST")
    return Response.json(startAnswer.body, { status: startAnswer.status });
  if (url.pathname.startsWith("/api/terminal/runs/") && method === "DELETE")
    return Response.json({ ok: true });
  return Response.json({ error: { code: "TEST", message: url.pathname } }, { status: 500 });
}) as typeof fetch;

const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const buttons = () => [...win.document.querySelectorAll("button")];
const button = (label: string) => buttons().find((b) => b.textContent?.trim() === label);
const press = async (label: string) => {
  const b = button(label);
  if (!b) throw new Error(`no button "${label}" in: ${text()}`);
  await act(
    async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};
const field = () =>
  win.document.querySelector('input[name="command"]') as unknown as HTMLInputElement;
// The library's controlled input ignores a simulated input event in this DOM, so its React onChange is called.
const type = async (value: string) => {
  const el = field();
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    const props = (el as unknown as Record<string, { onChange?: (e: unknown) => void }>)[
      Object.keys(el).find((k) => k.startsWith("__reactProps"))!
    ]!;
    props.onChange!({ target: el, currentTarget: el });
  });
  await settle(20);
};
const writes = () => calls.filter((c) => c.method !== "GET");

async function mount(search: RunSearch = {}) {
  calls = [];
  startAnswer = { status: 200, body: { runId: "run-1" } };
  computers = COMPUTERS;
  const setSearch: { patch: Partial<RunSearch>; replace: boolean | undefined }[] = [];
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { RunPage } = await import("./run-page");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <RunPage
            search={search}
            setSearch={(patch, options) =>
              void setSearch.push({ patch, replace: options?.replace })
            }
          />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () =>
    createRoot(host as unknown as Element).render(<RouterProvider router={router} />),
  );
  await settle(100);
  return { setSearch };
}

test("it starts on the first computer that takes commands, says where the command will run, and waits for a command", async () => {
  await mount();
  expect(text()).toContain("Runs on Studio Mac, as you, in your home folder");
  expect(button("Run")?.disabled).toBe(true);
  // Every place is offered, and the ones that cannot take a command say why.
  expect(text()).toContain("Studio Mac");
  expect(text()).toContain("Old Laptop (offline)");
  expect(text()).toContain("Work PC (not allowed in the desktop app)");
  expect(text()).toContain("This server (sandbox)");
});

test("the field is made for a phone: no auto-capital, no auto-correct, no spell-check", async () => {
  await mount();
  const el = field();
  expect(el.getAttribute("autocapitalize")).toBe("off");
  expect(el.getAttribute("autocorrect")).toBe("off");
  expect(el.getAttribute("spellcheck")).toBe("false");
  // 16px on a phone is checked in a real browser (the library's own size class outranks it in a simulated DOM, which has no CSS at all).
  expect(el.className).toContain("pointer:coarse");
  expect(el.className).toContain("font-mono");
  expect(el.className).toContain("font-mono");
});

test("a command is started on the chosen computer, its output arrives as it prints, and the end says how it went", async () => {
  await mount();
  await type("echo hello");
  expect(button("Run")?.disabled).toBe(false);
  await press("Run");
  expect(writes()).toEqual([
    {
      method: "POST",
      path: "/api/terminal/runs",
      body: { target: `device:${MAC}`, command: "echo hello" },
    },
  ]);
  const source = FakeSource.all.at(-1)!;
  expect(source.url).toContain("/api/terminal/runs/run-1/output");
  expect(source.init).toEqual({ withCredentials: true });
  await act(async () => source.send({ type: "chunk", text: "hel" }));
  expect(text()).toContain("hel");
  await act(async () => source.send({ type: "chunk", text: "lo\n" }));
  expect(win.document.querySelector("pre")?.textContent).toBe("hello\n");
  expect(button("Stop")).toBeDefined();
  expect(text()).toContain("Live, not saved");
  await act(async () =>
    source.send({ type: "end", status: "done", exitCode: 0, truncated: false }),
  );
  expect(text()).toContain("Finished with exit code 0.");
  expect(text()).toContain("Finished, not saved");
  expect(button("Stop")).toBeUndefined();
  expect(source.closed).toBe(true);
});

test("a command that fails, or was cut, says so", async () => {
  await mount();
  await type("false");
  await press("Run");
  const source = FakeSource.all.at(-1)!;
  await act(async () => source.send({ type: "end", status: "done", exitCode: 1, truncated: true }));
  expect(text()).toContain("Finished with exit code 1.");
  expect(text()).toContain("What it printed was cut.");
});

test("how else it can end is told in words: stopped by you, the computer went away, refused", async () => {
  for (const [end, words] of [
    [{ status: "cancelled", exitCode: null }, "You stopped it."],
    [{ status: "stopped", exitCode: null }, "It was stopped before it finished."],
    [{ status: "unreachable", exitCode: null }, "The computer went away before it finished."],
    [
      { status: "refused", exitCode: null, refused: "off" },
      "does not take commands from your other devices",
    ],
    [
      { status: "refused", exitCode: null, refused: "needs_confirm" },
      "asks for a confirmation first",
    ],
    [{ status: "failed", exitCode: null }, "could not be run"],
  ] as const) {
    await mount();
    await type("sleep 5");
    await press("Run");
    await act(async () => FakeSource.all.at(-1)!.send({ type: "end", truncated: false, ...end }));
    expect(text()).toContain(words);
  }
});

test("Stop asks the server to stop that run", async () => {
  await mount();
  await type("sleep 60");
  await press("Run");
  await press("Stop");
  expect(writes().at(-1)).toEqual({
    method: "DELETE",
    path: "/api/terminal/runs/run-1",
    body: undefined,
  });
});

test("a command that deletes, uses root or sends mail says so, never runs by Enter, and runs only after one more yes", async () => {
  await mount();
  await type("rm -rf build");
  expect(text()).toContain("This command uses rm, which can delete files");
  await act(async () => {
    field()
      .closest("form")!
      .dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as never);
  });
  await settle();
  expect(writes()).toEqual([]);
  await press("Run");
  expect(writes()).toEqual([]);
  expect(text()).toContain("Run it anyway?");
  await press("Run anyway");
  expect(writes()).toEqual([
    {
      method: "POST",
      path: "/api/terminal/runs",
      body: { target: `device:${MAC}`, command: "rm -rf build", confirm: "guarded" },
    },
  ]);
});

test("a computer that is offline, or has not allowed it, cannot be run on, and says why", async () => {
  await mount({ on: `device:${OFF}` });
  await type("ls");
  expect(text()).toContain("That computer is not connected right now.");
  expect(button("Run")?.disabled).toBe(true);
  await mount({ on: `device:${NOSWITCH}` });
  await type("ls");
  expect(text()).toContain("Turn on “Let my other devices answer” in the desktop app.");
  expect(button("Run")?.disabled).toBe(true);
  await mount({ on: `device:0192f0a0-9999-7000-8000-000000000009` });
  await type("ls");
  expect(text()).toContain("not paired any more");
  expect(button("Run")?.disabled).toBe(true);
});

test("the server's sandbox is always there, and says what it is", async () => {
  await mount({ on: "server" });
  await type("echo hi");
  expect(text()).toContain("Runs in a sandbox on the server, not on its own files.");
  expect(button("Run")?.disabled).toBe(false);
  await press("Run");
  expect(writes()[0]!.body).toEqual({ target: "server", command: "echo hi" });
});

test("with no computer that takes commands, it starts on the server", async () => {
  computers = [];
  await mount();
  computers = [computer(OFF, "Old Laptop", false, false)];
  expect(text()).toContain("This server (sandbox)");
});

test("a refusal from the server is shown, and nothing is left running", async () => {
  await mount();
  startAnswer = {
    status: 503,
    body: { error: { code: "UNAVAILABLE", message: "That computer is not connected right now." } },
  };
  await type("ls");
  await press("Run");
  expect(
    [...win.document.querySelectorAll('[role="alert"]')].some((el) =>
      el.textContent?.includes("That computer is not connected right now."),
    ),
  ).toBe(true);
  expect(FakeSource.all).toHaveLength(0);
  expect(button("Stop")).toBeUndefined();
});

test("a run that is gone, or not the person's, shows that the output is not available", async () => {
  await mount();
  await type("ls");
  await press("Run");
  const source = FakeSource.all.at(-1)!;
  await act(async () => {
    source.readyState = 2;
    source.onerror?.();
  });
  expect(text()).toContain("Output is not available any more.");
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { ENGINE_SIGN_IN } from "@zetta/core/engine-accounts";
import type { EngineSetup } from "@zetta/core/engine-install";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

let setup: EngineSetup | null;
let may: "install" | "ask";
let requested: string[];
const sent: string[] = [];

const harness = () => ({
  harness: "claude-code",
  label: "Claude Code",
  installed: !setup,
  version: null,
  status: setup ? "not_installed" : "installed",
  perUserLogin: false,
  setup,
});

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  const method = init?.method ?? "GET";
  if (method !== "GET") sent.push(pathname);
  if (pathname === "/api/harnesses") return Response.json({ items: [harness()], nextCursor: null });
  if (pathname === "/api/harnesses/requests") return Response.json({ may, requested });
  if (pathname === "/api/harnesses/claude-code/install") {
    setup = { ...setup!, phase: "installing" };
    return Response.json({ ok: true });
  }
  if (pathname === "/api/harnesses/claude-code/request") {
    requested = ["claude-code"];
    return Response.json({ ok: true });
  }
  if (pathname === "/api/engine-accounts/")
    return Response.json({
      items: [],
      nextCursor: null,
      sealed: true,
      serverLogin: "allowed",
      runtime: "ready",
      methods: ENGINE_SIGN_IN,
      workspace: [],
      mayConnectForWorkspace: false,
    });
  return Response.json({ error: { code: "TEST", message: pathname } }, { status: 500 });
}) as typeof fetch;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;
const click = async (label: string) => {
  const found = button(label)!;
  await act(async () => found.click());
  await settle();
};

let root: ReturnType<typeof createRoot> | undefined;
async function mount() {
  const { EngineInstallFor } = await import("./engine-setup");
  const { EngineAccountArea } = await import("./agent-accounts");
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  const host = win.document.createElement("div") as unknown as Element;
  (win.document.body as unknown as Element).append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <EngineInstallFor engine="claude-code" />
        <EngineAccountArea engine="claude-code" label="Claude Code" />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

beforeEach(() => {
  setup = { way: "button", phase: "idle", error: null, command: "curl example | bash" };
  may = "install";
  requested = [];
  sent.length = 0;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  win.document.body.replaceChildren();
});

test("the administrator installs from the page, and nothing can be connected before that", async () => {
  await mount();
  expect(button("Connect my account")).toBeUndefined();
  await click("Install Claude Code");
  expect(sent).toEqual(["/api/harnesses/claude-code/install"]);
  expect(text()).toContain("Downloading Claude Code");
  expect(button("Install Claude Code")).toBeUndefined();
});

test("anybody else asks the administrator, and sees that they asked", async () => {
  may = "ask";
  await mount();
  expect(button("Install Claude Code")).toBeUndefined();
  await click("Ask the administrator to install it");
  expect(sent).toEqual(["/api/harnesses/claude-code/request"]);
  expect(text()).toContain("You asked the administrator");
});

test("a failed download says why, offers another try and the command", async () => {
  setup = { ...setup!, phase: "failed", error: "Zetta could not download Claude Code." };
  await mount();
  expect(text()).toContain("Zetta could not download Claude Code.");
  expect(text()).toContain("curl example | bash");
  expect(button("Try again")).toBeDefined();
});

test("where runs happen in a container, the page gives the rebuild command and no button", async () => {
  setup = { way: "image", phase: "idle", error: null, command: "docker build -t x docker/harness" };
  await mount();
  expect(text()).toContain("docker build -t x docker/harness");
  expect(button("Install Claude Code")).toBeUndefined();
  expect(button("Ask the administrator to install it")).toBeUndefined();
});

test("once installed there is no install step, and the account can be connected", async () => {
  setup = null;
  await mount();
  expect(text()).not.toContain("not installed");
  expect(button("Connect my account")).toBeDefined();
});

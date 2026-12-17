import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import { studioTabs } from "./studio-tabs";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const requests: { method: string; path: string; search: string }[] = [];
let verifyAnswer: Response | undefined;
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push({ method: init?.method ?? "GET", path: url.pathname, search: url.search });
  if (url.pathname === "/api/audit/status")
    return Response.json({
      status: {
        sealedThrough: "2026-12-10T00:00:00.000Z",
        lastSealSeq: 7,
        lastSealHash: "a".repeat(64),
        lastSealedAt: "2026-12-11T01:00:00.000Z",
        eventsNotSealedYet: 12,
      },
    });
  if (url.pathname === "/api/audit/key")
    return Response.json({
      keys: [{ id: "0190aaaa-0000-7000-8000-12345678abcd", publicKey: "MCowBQYDK2VwAyEA" }],
      activeId: "x",
    });
  if (url.pathname === "/api/audit/verify" && verifyAnswer) return verifyAnswer;
  return Response.json(
    { error: { code: "TEST", message: `unexpected ${url.pathname}` } },
    { status: 500 },
  );
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  verifyAnswer = undefined;
});
const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";

async function mount(search: { from?: string; to?: string } = {}) {
  const { Governance } = await import("./governance");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Governance onError={() => {}} search={search} setSearch={() => {}} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}

describe("Studio > Governance", () => {
  test("it is a Studio tab with a blurb", () => {
    const tab = studioTabs.find((t) => t.slug === "governance")!;
    expect(tab.label).toBe("Governance");
    expect(tab.blurb.length).toBeGreaterThan(10);
  });

  test("it shows where the chain stands", async () => {
    await mount();
    expect(text()).toContain("Sealed through");
    expect(text()).toContain("7");
    expect(text()).toContain("Events not sealed yet");
    expect(text()).toContain("12");
  });

  test("the range comes from the address and the export links carry it", async () => {
    await mount({ from: "2026-11-01", to: "2026-11-30" });
    const input = (name: string) =>
      win.document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    expect(input("from").value).toBe("2026-11-01");
    expect(input("to").value).toBe("2026-11-30");
    const links = [...win.document.querySelectorAll<HTMLAnchorElement>("a[download]")].map(
      (a) => new URL(a.href),
    );
    expect(links).toHaveLength(2);
    const pack = links.find((u) => u.searchParams.get("format") === "json")!;
    expect(pack.pathname).toBe("/api/audit/export");
    expect(pack.searchParams.get("from")).toBe("2026-11-01T00:00:00.000Z");
    // The last day is included: the export ends where the next day starts.
    expect(pack.searchParams.get("to")).toBe("2026-12-01T00:00:00.000Z");
    expect(links.some((u) => u.searchParams.get("format") === "csv")).toBe(true);
  });

  test("a range longer than a year offers no download", async () => {
    await mount({ from: "2025-01-01", to: "2026-12-01" });
    expect(win.document.querySelectorAll("a[download]")).toHaveLength(0);
    expect(text()).toContain("A range is at most a year.");
  });

  test("the public key is shown with a copy button that has a name", async () => {
    await mount();
    expect(text()).toContain("MCowBQYDK2VwAyEA");
    expect(win.document.querySelector('button[aria-label="Copy the key"]')).not.toBeNull();
  });

  test("a file that is a pack is sent to be checked and the answer is shown", async () => {
    verifyAnswer = Response.json({
      result: {
        ok: false,
        findings: [{ code: "event_changed", seq: 3, message: "x" }],
        sealsChecked: 3,
        eventsChecked: 40,
      },
    });
    await mount();
    const input = win.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new win.File([JSON.stringify({ version: 1 })], "pack.json", {
      type: "application/json",
    });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new win.Event("change", { bubbles: true }));
    });
    await settle(150);
    expect(requests.some((r) => r.method === "POST" && r.path === "/api/audit/verify")).toBe(true);
    expect(text()).toContain("The pack does not match its seals.");
    expect(text()).toContain("Seal 3: an event was changed.");
  });

  test("a file that is not JSON is refused without asking the server", async () => {
    await mount();
    const input = win.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new win.File(["not json"], "pack.json", { type: "application/json" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new win.Event("change", { bubbles: true }));
    });
    await settle(150);
    expect(requests.some((r) => r.path === "/api/audit/verify")).toBe(false);
    expect(text()).toContain("That file is not an activity pack.");
  });
});

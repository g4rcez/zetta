import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import { HOLD_MS, TAP_SLOP, gestureOf } from "./phone-viewer";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
const realFormData = globalThis.FormData;
globalThis.Event = win.Event as unknown as typeof Event;
// The page reads a form with FormData, which has to be the window's to see the fields of the window's forms.
globalThis.FormData = win.FormData as unknown as typeof FormData;
(win.HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture =
  () => {};
afterAll(() => {
  globalThis.Event = realEvent;
  globalThis.FormData = realFormData;
});

const PHONE = { width: 1000, height: 2000 };
describe("what a gesture on the picture asks of the phone", () => {
  test("a tap lands on the same pixel whatever size the picture is shown at", () => {
    expect(gestureOf({ x: 0.5, y: 0.25 }, { x: 0.5, y: 0.25 }, 80, PHONE)).toEqual({
      type: "click",
      x: 500,
      y: 500,
    });
    expect(
      gestureOf({ x: 0.5, y: 0.25 }, { x: 0.5, y: 0.25 }, 80, { width: 500, height: 1000 }),
    ).toEqual({
      type: "click",
      x: 250,
      y: 250,
    });
  });
  test("a little movement is still a tap, and a long hold is a press and hold", () => {
    expect(gestureOf({ x: 0.1, y: 0.1 }, { x: 0.1 + TAP_SLOP / 2, y: 0.1 }, 100, PHONE).type).toBe(
      "click",
    );
    expect(gestureOf({ x: 0.1, y: 0.1 }, { x: 0.1, y: 0.1 }, HOLD_MS, PHONE)).toEqual({
      type: "long_press",
      x: 100,
      y: 200,
    });
  });
  test("a drag is a swipe from where it began to where it ended, as long as it took", () => {
    expect(gestureOf({ x: 0.5, y: 0.8 }, { x: 0.5, y: 0.2 }, 250, PHONE)).toEqual({
      type: "swipe",
      x1: 500,
      y1: 1600,
      x2: 500,
      y2: 400,
      durationMs: 250,
    });
    const quick = gestureOf({ x: 0, y: 0 }, { x: 1, y: 1 }, 5, PHONE);
    const slow = gestureOf({ x: 0, y: 0 }, { x: 1, y: 1 }, 99_999, PHONE);
    expect([quick, slow].map((g) => (g.type === "swipe" ? g.durationMs : 0))).toEqual([100, 1500]);
  });
});

const ID = "0190aaaa-0000-7000-8000-0000000000d1";
// A real 1x1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
let control: "agent" | "human" = "agent";
let screenshotStatus = 200;
const requests: { method: string; path: string; body: unknown }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  requests.push({
    method,
    path: url.pathname,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  if (url.pathname === "/api/computer/vms")
    return Response.json({
      items: [
        {
          id: ID,
          name: "Pixel",
          kind: "extra",
          target: "vm",
          driver: "adb",
          os: "android",
          purpose: null,
          createdByBotId: null,
          status: "running",
          control,
          epoch: 1,
        },
      ],
      nextCursor: null,
    });
  if (url.pathname === `/api/computer/vms/${ID}/screenshot`)
    return screenshotStatus === 200
      ? Response.json({ png: PNG })
      : Response.json(
          { error: { code: "NOT_FOUND", message: "stopped" } },
          { status: screenshotStatus },
        );
  return Response.json({ vm: { control: "human", epoch: 2 }, ok: true });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  control = "agent";
  screenshotStatus = 200;
});
const settle = (ms = 150) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  ) as HTMLButtonElement | undefined;

async function mount() {
  const { PhoneConsole } = await import("./phone-viewer");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <PhoneConsole vmId={ID} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}

describe("the phone console", () => {
  test("shows the phone's name and its screen as a picture", async () => {
    await mount();
    expect(text()).toContain("Pixel");
    const img = win.document.querySelector<HTMLImageElement>('img[alt="The phone\'s screen"]')!;
    expect(img.getAttribute("src")).toBe(`data:image/png;base64,${PNG}`);
  });

  test("a person who is only watching cannot tap, press Back or type", async () => {
    await mount();
    expect(text()).toContain("Take over to use the phone.");
    expect(button("Back")!.disabled).toBe(true);
    expect(button("Home")!.disabled).toBe(true);
    expect(win.document.querySelector<HTMLInputElement>('input[name="text"]')!.disabled).toBe(true);
  });

  test("taking over asks the server, and the answer says who held the phone before", async () => {
    await mount();
    await act(async () => void button("Take over")!.click());
    await settle();
    const sent = requests.find((r) => r.path.endsWith("/takeover"));
    expect(sent?.body).toEqual({ human: true, expected: "agent" });
  });

  test("holding the phone, Back, Home and Enter are sent as they are", async () => {
    control = "human";
    await mount();
    expect(text()).toContain("hold to press and hold");
    for (const label of ["Back", "Home", "Enter"])
      await act(async () => void button(label)!.click());
    await settle();
    expect(requests.filter((r) => r.path.endsWith("/action")).map((r) => r.body)).toEqual([
      { type: "back" },
      { type: "home" },
      { type: "key", key: "Return" },
    ]);
  });

  test("a tap on the picture is sent in the phone's own pixels", async () => {
    control = "human";
    await mount();
    const img = win.document.querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: 1000 });
    Object.defineProperty(img, "naturalHeight", { value: 2000 });
    img.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 250,
      height: 500,
      right: 250,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON() {},
    });
    await act(async () => img.dispatchEvent(new win.Event("load")));
    const group = win.document.querySelector('[role="group"]')!;
    const at = (type: string, x: number, y: number) => {
      const e = new win.Event(type, { bubbles: true }) as unknown as PointerEvent;
      Object.assign(e, { clientX: x, clientY: y, pointerId: 1 });
      return e;
    };
    await act(async () => {
      group.dispatchEvent(at("pointerdown", 125, 125));
      group.dispatchEvent(at("pointerup", 125, 125));
    });
    await settle();
    expect(requests.filter((r) => r.path.endsWith("/action")).map((r) => r.body)).toEqual([
      { type: "click", x: 500, y: 500 },
    ]);
  });

  test("a tap while a bot holds the phone is not sent", async () => {
    await mount();
    const group = win.document.querySelector('[role="group"]')!;
    await act(async () => {
      group.dispatchEvent(new win.Event("pointerdown", { bubbles: true }));
      group.dispatchEvent(new win.Event("pointerup", { bubbles: true }));
    });
    expect(requests.some((r) => r.path.endsWith("/action"))).toBe(false);
  });

  test("text is typed on the phone through the server", async () => {
    control = "human";
    await mount();
    const input = win.document.querySelector<HTMLInputElement>('input[name="text"]')!;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "hello");
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form!.requestSubmit();
    });
    await settle();
    expect(requests.find((r) => r.path.endsWith("/paste"))?.body).toEqual({ text: "hello" });
  });

  test("a stopped phone says so and can be started", async () => {
    screenshotStatus = 404;
    await mount();
    expect(text()).toContain("This computer is stopped.");
    await act(async () => void button("Start it")!.click());
    await settle();
    expect(requests.some((r) => r.method === "POST" && r.path.endsWith("/start"))).toBe(true);
  });

  test("every icon-only button has a name", async () => {
    await mount();
    for (const b of win.document.querySelectorAll("button"))
      expect((b.textContent ?? "").trim() || b.getAttribute("aria-label")).toBeTruthy();
  });
});

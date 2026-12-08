import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const MAC = "0192f0a0-1111-7000-8000-000000000001";
let frames: string[] = [];
let revoked: string[] = [];
let answer: { status: number; code?: string } = { status: 200 };
let visible = "visible";
let shots = 0;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

beforeEach(() => {
  frames = [];
  revoked = [];
  shots = 0;
  answer = { status: 200 };
  visible = "visible";
  let n = 0;
  URL.createObjectURL = (() => `blob:test/${++n}`) as never;
  URL.revokeObjectURL = ((u: string) => void revoked.push(u)) as never;
  Object.defineProperty(win.document, "visibilityState", {
    configurable: true,
    get: () => visible,
  });
  Object.assign(globalThis, { document: win.document });
});
/** Every page a test mounted: each is taken down after the test, so its timer cannot count in the next one. */
const mounted: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

globalThis.fetch = (async (input: URL | Request | string) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === "/api/devices")
    return Response.json({
      items: [
        {
          id: MAC,
          name: "Studio Mac",
          platform: "darwin",
          online: true,
          ownerAccess: true,
          screen: true,
          lastSeenAt: null,
          botIds: [],
          createdAt: "2026-12-08T10:00:00Z",
        },
      ],
      nextCursor: null,
    });
  if (url.pathname === `/api/devices/${MAC}/screen`) {
    shots++;
    frames.push(url.href);
    if (answer.status !== 200)
      return Response.json(
        { error: { code: answer.code, message: "x" } },
        { status: answer.status },
      );
    return new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" }), {
      headers: { "content-type": "image/jpeg" },
    });
  }
  return Response.json({ error: { code: "TEST" } }, { status: 500 });
}) as typeof fetch;

const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
const press = async (label: string) => {
  const b = button(label);
  if (!b) throw new Error(`no button "${label}" in: ${text()}`);
  await act(
    async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};
const image = () => win.document.querySelector("img") as unknown as HTMLImageElement | null;

async function mount() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ScreenPage } = await import("./screen-page");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <ScreenPage id={MAC} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  let root!: ReturnType<typeof createRoot>;
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(<RouterProvider router={router} />);
  });
  await settle(120);
  let gone = false;
  const unmount = async () => {
    if (gone) return;
    gone = true;
    await act(async () => void root.unmount());
  };
  mounted.push(unmount);
  return { unmount };
}

test("it names the computer, shows its picture at once, and says the page can only look", async () => {
  await mount();
  expect(text()).toContain("Screen of Studio Mac");
  expect(image()?.getAttribute("src")).toBe("blob:test/1");
  expect(image()?.getAttribute("alt")).toBe("The screen of Studio Mac");
  expect(text()).toContain("Live");
  expect(text()).toContain("View only");
  expect(frames[0]).toContain(`/api/devices/${MAC}/screen`);
});

test("while live it renews the picture, and lets go of the one it replaced", async () => {
  await mount();
  await settle(1_700);
  expect(shots).toBeGreaterThanOrEqual(2);
  expect(image()?.getAttribute("src")).not.toBe("blob:test/1");
  expect(revoked).toContain("blob:test/1");
});

test("Pause stops asking, Resume asks again, and Refresh takes one picture now", async () => {
  await mount();
  await press("Pause");
  expect(text()).toContain("Paused");
  const paused = shots;
  await settle(1_700);
  expect(shots).toBe(paused);
  await press("Refresh now");
  expect(shots).toBe(paused + 1);
  await press("Resume");
  expect(text()).toContain("Live");
  expect(shots).toBeGreaterThan(paused + 1);
});

test("a tab nobody is looking at asks for nothing", async () => {
  visible = "hidden";
  await mount();
  await settle(1_700);
  expect(shots).toBe(0);
});

test("a computer that says no is explained once and left alone, not asked again and again", async () => {
  answer = { status: 403, code: "DENIED" };
  await mount();
  expect(text()).toContain("does not let your other devices in");
  expect(image()).toBeNull();
  const asked = shots;
  await settle(1_700);
  expect(shots).toBe(asked);
});

test("a screen that cannot be captured points at the permission, and keeps trying", async () => {
  answer = { status: 502, code: "UNAVAILABLE" };
  await mount();
  expect(text()).toContain("Screen Recording");
  const asked = shots;
  await settle(1_700);
  expect(shots).toBeGreaterThan(asked);
});

test("Full size and Fit to screen change how the picture is laid out", async () => {
  await mount();
  expect(image()?.className).toContain("w-full");
  await press("Full size");
  expect(image()?.className).toContain("max-w-none");
  await press("Fit to screen");
  expect(image()?.className).toContain("w-full");
});

test("leaving the page lets go of the picture and stops asking", async () => {
  const { unmount } = await mount();
  const shown = image()?.getAttribute("src");
  await unmount();
  expect(revoked).toContain(shown as string);
  const asked = shots;
  await settle(1_700);
  expect(shots).toBe(asked);
});

import { afterEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import type { Product } from "@zetta/core/product-label";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const COLA: Product = {
  gtin: "7894900011517",
  kind: "food",
  name: "Refrigerante",
  brand: "Marca",
  quantity: "2 l",
  ingredients: "água, açúcar",
  allergens: ["milk"],
  traces: [],
  additives: ["150d"],
  form: "liquid",
  nutrition: {
    energyKcal: 44,
    carbohydrates: null,
    sugars: 10.6,
    fat: null,
    protein: null,
    fiber: null,
  },
  label: {
    seal: "applies",
    lines: [
      { nutrient: "added_sugars", verdict: "high", value: 10.6, limit: 7.5 },
      { nutrient: "saturated_fat", verdict: "unknown", value: null, limit: 3 },
      { nutrient: "sodium", verdict: "below", value: 5, limit: 300 },
    ],
  },
  source: { url: "https://world.openfoodfacts.org/product/7894900011517", updatedAt: null },
};
let asked: string[] = [];
globalThis.fetch = (async (input: URL | string) => {
  const { pathname } = new URL(String(input));
  if (pathname.startsWith("/api/products/")) asked.push(pathname);
  if (pathname === "/api/products/7894900011517") return Response.json({ product: COLA });
  return Response.json({ error: { code: "NOT_FOUND", message: "x" } }, { status: 404 });
}) as typeof fetch;

/** The phone app: its camera reads the next of these. */
let camera: (() => Promise<unknown>) | undefined;
const scans: unknown[] = [];
const inPhone = () => {
  Object.defineProperty(win.navigator, "userAgent", {
    value: "Mozilla/5.0 (iPhone) ZettaMobile/1",
    configurable: true,
  });
  Object.assign(win, {
    webkit: {
      messageHandlers: {
        zetta: {
          postMessage: (m: { method: string; args: unknown }) =>
            m.method === "scan" ? (scans.push(m.args), camera!()) : Promise.resolve({}),
        },
      },
    },
  });
};

const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const links = () =>
  [...win.document.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
const press = async (name: string) => {
  const button = [...win.document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(name),
  );
  if (!button) throw new Error(`no button "${name}"`);
  await act(async () => button.click());
  await settle();
};

let root: ReturnType<typeof createRoot> | undefined;
let address: string | undefined;
async function mount(code?: string) {
  const { ScanPage } = await import("./scan-page");
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  asked = [];
  address = code;
  function Page() {
    const [value, setValue] = useState(code);
    address = value;
    return (
      <QueryClientProvider client={queryClient}>
        <ScanPage code={value} onCode={setValue} />
      </QueryClientProvider>
    );
  }
  const host = win.document.createElement("div");
  win.document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Page />));
  await settle();
}
afterEach(async () => {
  await act(async () => root?.unmount());
  win.document.body.innerHTML = "";
});

test("in a browser there is no camera, and a number in the address shows its product", async () => {
  await mount("7894900011517");
  expect(text()).toContain("The camera works in the Zetta phone app");
  expect(text()).not.toContain("Scan a QR code");
  expect(text()).toContain("Refrigerante");
  expect(text()).toContain("Added sugar10.6 g (limit 7.5 g)High");
  // What nobody knows is said, not read as good.
  expect(text()).toContain("Saturated fatNo reliable amount: read the pack.Not known");
  expect(text()).toContain("Contains: milk");
  expect(text()).toContain("INS 150d");
});

test("a wrong number, a shop's own code and an unknown product are not the same answer", async () => {
  await mount("7894900011518");
  expect(text()).toContain("That is not a product's number");
  await act(async () => root!.unmount());
  await mount("2000000000008");
  expect(text()).toContain("The shop made this code");
  expect(asked).toEqual([]);
  await act(async () => root!.unmount());
  await mount("7891000100103");
  expect(text()).toContain("Nobody has added 7891000100103");
});

test("the phone's camera reads a product, and its number goes to the address", async () => {
  inPhone();
  camera = async () => ({ text: "7894900011517" });
  await mount();
  await press("Scan a product");
  expect(scans.at(-1)).toEqual({ kind: "product" });
  expect(address).toBe("7894900011517");
  expect(text()).toContain("Refrigerante");
});

test("a QR code's link waits for a press, shows its site and never goes to the address or the server", async () => {
  camera = async () => ({ text: "http://example.invalid/promo" });
  await mount("7894900011517");
  await press("Scan a QR code");
  expect(scans.at(-1)).toEqual({ kind: "qr" });
  expect(text()).toContain("This link goes toexample.invalid");
  expect(text()).toContain("not encrypted");
  expect(links()).toEqual(["http://example.invalid/promo"]);
  expect(win.document.querySelector("a")?.getAttribute("rel")).toBe("noopener noreferrer");
  expect(address).toBeUndefined();
  expect(asked).toEqual(["/api/products/7894900011517"]);
});

test("a script or a sign-in code in a QR code has nothing to press", async () => {
  camera = async () => ({ text: "javascript:alert(document.cookie)" });
  await mount();
  await press("Scan a QR code");
  expect(text()).toContain("javascript:alert(document.cookie)");
  expect(links()).toEqual([]);
  camera = async () => ({ text: "https://zetta.invalid/pair#abcdefgh12345678" });
  await press("Scan a QR code");
  expect(text()).toContain("Someone else's code would sign you in");
  expect(links()).toEqual([]);
});

test("closing the camera changes nothing, and an app too old to scan says so", async () => {
  camera = async () => ({ text: null });
  await mount("7894900011517");
  await press("Scan a QR code");
  expect(text()).toContain("Refrigerante");
  camera = () => Promise.reject(new Error("UNKNOWN_METHOD"));
  await press("Scan a product");
  expect(text()).toContain("Update the Zetta app");
});

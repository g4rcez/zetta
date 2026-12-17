import { afterAll, afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import { createSettle } from "@/test-support/settle";
import { setupDom } from "../skills/dom-env";

const win = setupDom();
// The router scrolls to the top after a navigation; the fake window has no scrollTo.
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};
afterAll(() => {
  delete (globalThis as { scrollTo?: () => void }).scrollTo;
});

const row = (over: Record<string, unknown>) => ({
  id: "a1",
  title: "Weekly report",
  description: "",
  fileName: "weekly.md",
  mimeType: "text/markdown",
  kind: "markdown",
  size: 20,
  botId: null,
  conversationId: null,
  routineRunId: null,
  pinnedAt: null,
  createdAt: "2026-11-05T00:00:00Z",
  ...over,
});
let artifact: ReturnType<typeof row>;
let content = "";
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input));
  if (url.pathname === "/api/artifacts/a1") return Response.json({ artifact });
  if (url.pathname === "/api/artifacts/a1/content") return new Response(content);
  return Response.json({ items: [], nextCursor: null });
}) as typeof fetch;

const { track, settle } = createSettle(act, () => win.document.body.innerHTML);
globalThis.fetch = track(globalThis.fetch);
const unmount: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of unmount.splice(0)) await u();
  win.document.body.replaceChildren();
});

async function open() {
  const { createRoot } = await import("react-dom/client");
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ArtifactPage } = await import("./artifact-page");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <ArtifactPage id="a1" />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  unmount.push(() => act(async () => root.unmount()));
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  await settle();
}
const formats = () =>
  [...win.document.querySelectorAll("a[data-format]")].map((a) => ({
    format: a.getAttribute("data-format"),
    path: new URL(a.getAttribute("href") ?? "").pathname,
    text: a.textContent?.trim(),
  }));

test("the page links only the formats the server offers for this artifact", async () => {
  artifact = row({ downloads: ["docx", "pdf"] });
  content = "# Weekly\n\ntext";
  await open();
  expect(formats()).toEqual([
    { format: "docx", path: "/api/artifacts/a1/export/docx", text: "Document (.docx)" },
    { format: "pdf", path: "/api/artifacts/a1/export/pdf", text: "PDF" },
  ]);
});

test("a presentation also gets slides, and a file with nothing to convert gets no format link", async () => {
  artifact = row({ downloads: ["docx", "pptx", "pdf"] });
  await open();
  expect(formats().map((f) => f.format)).toEqual(["docx", "pptx", "pdf"]);
  expect(formats()[1]!.text).toBe("Slides (.pptx)");
  for (const u of unmount.splice(0)) await u();
  win.document.body.replaceChildren();

  artifact = row({ kind: "csv", fileName: "t.csv", mimeType: "text/csv", downloads: [] });
  content = "a,b\n1,2";
  await open();
  expect(win.document.body.textContent).toContain("Weekly report");
  expect(formats()).toEqual([]);
  // The file itself can always be downloaded.
  expect(win.document.querySelector('a[href*="/content?download=1"]')).not.toBeNull();
});

test("a Markdown artifact shows its look, and the look line is not part of the text", async () => {
  artifact = row({
    downloads: ["docx", "pdf"],
    look: { heading: "#1e3a5f", headingFont: "Georgia" },
  });
  content =
    '<!-- zetta:look {"heading":"#1e3a5f","headingFont":"Georgia"} -->\n# Weekly\n\nBody text';
  await open();
  const column = win.document.querySelector(".reading")!;
  expect(column.getAttribute("data-look")).toBe("heading heading-font page");
  expect(column.getAttribute("data-theme-preview")).toBe("light");
  expect(column.getAttribute("style")).toContain("--look-heading: #1e3a5f");
  expect(column.getAttribute("style")).toContain('"Georgia", serif');
  expect(column.textContent).toContain("Body text");
  expect(column.textContent).not.toContain("zetta:look");
});

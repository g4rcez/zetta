import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const TOKEN = "zpt_test-token";
const RV = "0190aaaa-0000-7000-8000-0000000000a1";
const V1 = "0190aaaa-0000-7000-8000-0000000000c1";
const V2 = "0190aaaa-0000-7000-8000-0000000000c2";
let role: "viewer" | "approver" = "approver";
let reviewStatus = "in_review";
let kind: "video" | "image" = "video";
let answer = 200;
const requests: { method: string; path: string; body: unknown; credentials: string | undefined }[] =
  [];

const view = () => ({
  portal: { name: "Acme launch", role, label: "Ana" },
  reviews: [
    {
      id: RV,
      title: "Spring reel",
      kind,
      status: reviewStatus,
      state: "shown",
      currentVersionId: V2,
      versions: [
        { id: V1, number: 1, changeNote: "", createdAt: "2026-12-14T09:00:00.000Z" },
        { id: V2, number: 2, changeNote: "New music.", createdAt: "2026-12-15T09:00:00.000Z" },
      ],
      notes: [
        {
          id: "n1",
          versionId: V2,
          authorName: "Ana",
          anchorKind: "time",
          timeMs: 2100,
          x: null,
          y: null,
          w: null,
          h: null,
          body: "<img src=x onerror=alert(1)> louder",
          status: "open",
          createdAt: "x",
        },
        {
          id: "n2",
          versionId: V1,
          authorName: "Ana",
          anchorKind: "none",
          timeMs: null,
          x: null,
          y: null,
          w: null,
          h: null,
          body: "From version one.",
          status: "open",
          createdAt: "x",
        },
      ],
    },
  ],
  tasks: [{ id: "t1", title: "Cut the intro", status: "in_progress" }],
});
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  requests.push({
    method,
    path: url.pathname,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
    credentials: init?.credentials,
  });
  if (answer !== 200)
    return Response.json(
      { error: { code: "NOT_FOUND", message: "This link does not work." } },
      { status: answer },
    );
  if (url.pathname === `/api/portal/${TOKEN}` && method === "GET") return Response.json(view());
  return Response.json({ ok: true });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  role = "approver";
  reviewStatus = "in_review";
  kind = "video";
  answer = 200;
  win.localStorage.clear();
});
const settle = (ms = 150) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;

async function mount() {
  const { PortalPublicPage } = await import("../portal-public/portal-public-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <PortalPublicPage token={TOKEN} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}

describe("the client's page", () => {
  test("shows the portal, the review with its newest version and that version's notes, and the tasks", async () => {
    await mount();
    expect(text()).toContain("Acme launch");
    expect(text()).toContain("Spring reel");
    expect(text()).toContain("New music.");
    expect(text()).toContain("Cut the intro");
    const video = win.document.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toContain(
      `/api/portal/${TOKEN}/reviews/${RV}/versions/${V2}/content`,
    );
    expect(text()).toContain("louder");
    expect(text()).not.toContain("From version one.");
  });

  test("a note written by a client is text, never markup", async () => {
    await mount();
    expect(text()).toContain("<img src=x onerror=alert(1)> louder");
    // The editor draws a spacer image of its own; what must not exist is one that came out of the note.
    expect(win.document.querySelector("img[src], img[onerror]")).toBeNull();
  });

  test("no cookie goes with a request on a link", async () => {
    await mount();
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.credentials === "omit")).toBe(true);
  });

  test("another version is one click away, with its own notes", async () => {
    await mount();
    await act(async () => void button("Version 1")!.click());
    expect(text()).toContain("From version one.");
    const video = win.document.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toContain(`/versions/${V1}/content`);
  });

  test("an approver can decide with one tap; the decision goes to the server", async () => {
    await mount();
    expect(text()).toContain("You can leave notes, then approve or ask for changes.");
    await act(async () => void button("Approve")!.click());
    await settle();
    const sent = requests.find((r) => r.method === "POST");
    expect(sent?.path).toBe(`/api/portal/${TOKEN}/reviews/${RV}/decision`);
    expect(sent?.body).toEqual({ decision: "approve" });
  });

  test("asking for changes sends that decision", async () => {
    await mount();
    await act(async () => void button("Ask for changes")!.click());
    await settle();
    expect(requests.find((r) => r.method === "POST")?.body).toEqual({ decision: "changes" });
  });

  test("a link that only reads has no decision buttons", async () => {
    role = "viewer";
    await mount();
    expect(text()).toContain("This link lets you read and leave notes.");
    expect(button("Approve")).toBeUndefined();
    expect(button("Ask for changes")).toBeUndefined();
  });

  test("a decided review says where it stands instead of asking again", async () => {
    reviewStatus = "approved";
    await mount();
    expect(button("Approve")).toBeUndefined();
    expect(text()).toContain("You approved this. Thank you.");
  });

  test("a picture is shown as a picture", async () => {
    kind = "image";
    await mount();
    expect(win.document.querySelector("video")).toBeNull();
    expect(win.document.querySelector("img")?.getAttribute("src")).toContain(
      `/versions/${V2}/content`,
    );
  });

  test("a note needs a name and a text; sending it keeps the name and shows the pin's moment", async () => {
    await mount();
    expect(button("Send note")!.disabled).toBe(true);
    const name = win.document.querySelector<HTMLInputElement>('input[name="name"]')!;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(name, "Ana");
      name.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    // Still no text.
    expect(button("Send note")!.disabled).toBe(true);
    const content = win.document.querySelector(".cm-content") as HTMLElement;
    const view = EditorView.findFromDOM(content as never)!;
    await act(async () => {
      view.dispatch({
        changes: { from: 0, insert: "Cut the first second" },
        userEvent: "input.type",
      });
    });
    expect(button("Send note")!.disabled).toBe(false);
    await act(async () => void button("Send note")!.click());
    await settle();
    const sent = requests.find((r) => r.method === "POST");
    expect(sent?.path).toBe(`/api/portal/${TOKEN}/reviews/${RV}/notes`);
    expect(sent?.body).toEqual({
      body: "Cut the first second",
      name: "Ana",
      anchor: { kind: "time", timeMs: 0 },
      versionId: V2,
    });
    expect(win.localStorage.getItem("zetta-portal-name")).toBe("Ana");
  });

  test("a link that does not work says so, whatever the reason", async () => {
    answer = 404;
    await mount();
    expect(text()).toContain("This link does not work. Ask the person who sent it for a new one.");
    expect(win.document.querySelector("video")).toBeNull();
  });

  test("too many requests asks to wait", async () => {
    answer = 429;
    await mount();
    expect(text()).toContain("Too many requests.");
  });

  test("it draws no Zetta around the page", async () => {
    await mount();
    expect(win.document.querySelector("aside")).toBeNull();
    expect(win.document.querySelector("nav")).toBeNull();
  });
});

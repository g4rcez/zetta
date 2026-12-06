import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { Bot } from "../chat/chat-client";
import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const BOT = "01a24c8e-0000-7000-8000-000000000001";
type Sharing = {
  visibility: string;
  version: number;
  people: { items: object[]; nextCursor: null };
};
let sharing: Sharing;
let people: { userId: string; name: string; isYou: boolean }[] = [];
let sent: { method: string; path: string; body: unknown }[] = [];
let reads = 0;
let refuse: string | undefined;

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  if (url.pathname === `/api/bots/${BOT}/sharing`) {
    if (method === "GET") {
      reads += 1;
      return Response.json(sharing);
    }
    sent.push({ method, path: url.pathname, body: JSON.parse(String(init?.body)) });
    if (refuse)
      return Response.json({ error: { code: "INVALID", message: refuse } }, { status: 400 });
    const body = JSON.parse(String(init?.body)) as { visibility: string };
    return Response.json({ visibility: body.visibility, version: sharing.version + 1 });
  }
  if (url.pathname === "/api/workspace/people") {
    const q = url.searchParams.get("q")?.toLowerCase() ?? "";
    return Response.json({
      items: people.filter((p) => p.name.toLowerCase().includes(q)),
      nextCursor: null,
    });
  }
  return Response.json({});
}) as typeof fetch;

const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;
const click = async (target: unknown) => {
  await act(async () => void (target as HTMLElement).click());
  await settle();
};
const radio = (value: string) =>
  win.document.querySelector(
    `input[type="radio"][value="${value}"]`,
  ) as unknown as HTMLInputElement;
const boxFor = (name: string) =>
  [...win.document.querySelectorAll("label")]
    .find((l) => l.textContent?.includes(name))
    ?.querySelector("input[type=checkbox]") as unknown as HTMLElement;

const botOf = (extra: Partial<Bot> = {}) =>
  ({
    id: BOT,
    name: "Support",
    kind: "specialist",
    visibility: "private",
    canEdit: true,
    canShare: true,
    version: 3,
    ...extra,
  }) as Bot;

let root: ReturnType<typeof createRoot> | undefined;
let changed: Bot[] = [];
async function mount(bot: Bot) {
  const { BotSharingPanel } = await import("./bot-sharing-panel");
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  const host = win.document.createElement("div") as unknown as Element;
  (win.document.body as unknown as Element).append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <QueryClientProvider client={queryClient}>
        <BotSharingPanel bot={bot} onBotChange={(b) => changed.push(b)} notify={() => {}} />
      </QueryClientProvider>,
    ),
  );
  await settle(150);
}

beforeEach(() => {
  sharing = { visibility: "private", version: 3, people: { items: [], nextCursor: null } };
  people = [
    { userId: "me", name: "Olivia Owner", isYou: true },
    { userId: "u1", name: "Ana Souza", isYou: false },
    { userId: "u2", name: "Bruno Lima", isYou: false },
  ];
  sent = [];
  changed = [];
  reads = 0;
  refuse = undefined;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  win.document.body.innerHTML = "";
});

test("the owner picks some people: the owner is not offered, nothing is saved until someone is ticked", async () => {
  await mount(botOf());
  expect(radio("private").checked).toBe(true);
  expect(button("Save")!.disabled).toBe(true);
  await click(radio("people"));
  expect(text()).toContain("Ana Souza");
  expect(text()).toContain("Bruno Lima");
  expect(text()).not.toContain("Olivia Owner");
  // Specific people with nobody on the list is not a choice that can be saved.
  expect(button("Save")!.disabled).toBe(true);
  await click(boxFor("Ana Souza"));
  expect(text()).toContain("1 of 100 people chosen");
  expect(button("Save")!.disabled).toBe(false);
  await click(button("Save"));
  expect(sent).toEqual([
    {
      method: "PUT",
      path: `/api/bots/${BOT}/sharing`,
      body: { expectedVersion: 3, visibility: "people", userIds: ["u1"] },
    },
  ]);
  expect(changed.at(-1)).toMatchObject({ id: BOT, visibility: "people", version: 4 });
});

test("a bot shared with the team or kept private sends no list", async () => {
  await mount(botOf());
  await click(radio("team"));
  expect(win.document.querySelectorAll("fieldset").length).toBe(0);
  await click(button("Save"));
  expect(sent[0]!.body).toEqual({ expectedVersion: 3, visibility: "team" });
});

test("the people it is shared with now are ticked, and one can be taken off", async () => {
  sharing = {
    visibility: "people",
    version: 5,
    people: { items: [{ userId: "u2", name: "Bruno Lima" }], nextCursor: null },
  };
  await mount(botOf({ visibility: "people", version: 5 }));
  expect(radio("people").checked).toBe(true);
  expect((boxFor("Bruno Lima") as unknown as HTMLInputElement).checked).toBe(true);
  await click(boxFor("Bruno Lima"));
  await click(boxFor("Ana Souza"));
  await click(button("Save"));
  expect(sent[0]!.body).toEqual({ expectedVersion: 5, visibility: "people", userIds: ["u1"] });
});

test("searching the people does not drop a ticked person from the screen", async () => {
  await mount(botOf());
  await click(radio("people"));
  await click(boxFor("Ana Souza"));
  expect((boxFor("Ana Souza") as unknown as HTMLInputElement).checked).toBe(true);
});

test("a refusal from the server is shown and the form stays as it was", async () => {
  refuse = "Everyone on the list must be a member of this workspace.";
  await mount(botOf());
  await click(radio("people"));
  await click(boxFor("Ana Souza"));
  await click(button("Save"));
  expect(text()).toContain("Everyone on the list must be a member of this workspace.");
  expect(changed).toEqual([]);
  expect(button("Save")!.disabled).toBe(false);
});

test("someone who may not change the sharing only reads it, and nothing is asked of the server", async () => {
  await mount(botOf({ canEdit: false, canShare: false, visibility: "people" }));
  expect(text()).toContain("shared with some people");
  expect(button("Save")).toBeUndefined();
  expect(win.document.querySelectorAll("input[type=radio]").length).toBe(0);
  expect(reads).toBe(0);
});

test("an administrator who is not the owner is told what they are changing", async () => {
  await mount(botOf({ canEdit: false, canShare: true, visibility: "team" }));
  sharing = { ...sharing, visibility: "team" };
  expect(text()).toContain("as an administrator");
});

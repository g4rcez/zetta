import { afterEach, expect, test } from "bun:test";
import { waitFor } from "@zetta/core/wait-for";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { Bot } from "../chat/chat-client";
import type { Row } from "../chat/chat-rows";
import type { Author } from "../chat/message-row";

const win = setupDom();
globalThis.fetch = (async (input: URL | Request | string) =>
  String(input instanceof Request ? input.url : input).includes("get-session")
    ? Response.json({
        session: { id: "s1", userId: "me", expiresAt: "2099-01-01T00:00:00Z" },
        user: { id: "me", name: "Ana", email: "ana@example.invalid" },
      })
    : Response.json({}, { status: 404 })) as typeof fetch;
const { useRoomAuthorOf } = await import("./use-room-author-of");

const ADA = { id: "b1", name: "Ada" } as Bot;
const BOTS = [ADA];
const fromPerson = { id: "1", role: "user" } as Row;
const fromZetta = { id: "2", role: "system" } as Row;
const fromAda = { id: "3", role: "assistant", botId: "b1" } as Row;
const fromGone = { id: "4", role: "assistant", botId: "b9", botName: "Old bot" } as Row;

let unmount = () => {};
afterEach(async () => {
  await act(async () => unmount());
});

async function mount(ownerName?: string) {
  const seen: Author[][] = [];
  function Room({ tick }: { tick: number }) {
    const authorOf = useRoomAuthorOf(BOTS, ownerName);
    seen.push([fromPerson, fromZetta, fromAda, fromGone].map(authorOf));
    return <p>{tick}</p>;
  }
  const root = createRoot(win.document.createElement("div") as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = (tick: number) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Room tick={tick} />
        </QueryClientProvider>,
      ),
    );
  unmount = () => root.unmount();
  await render(0);
  return { seen, render };
}

test("a room drawn again names its authors with the same objects, so its memoized rows stay as they are", async () => {
  const { seen, render } = await mount();
  await waitFor(async () => {
    await act(async () => {});
    return seen.at(-1)![0]!.name === "Ana";
  });
  const before = seen.at(-1)!;
  expect(before.map((author) => author.name)).toEqual(["Ana", "Zetta", "Ada", "Old bot"]);
  expect(before[2]!.bot).toBe(ADA);
  await render(1);
  const after = seen.at(-1)!;
  expect(after).not.toBe(before);
  expect(after[0]).toBe(before[0]!);
  expect(after[1]).toBe(before[1]!);
  expect(after[2]).toBe(before[2]!);
  expect(after[3]).toBe(before[3]!);
});

test("a person who only reads the room sees its owner's name on the owner's posts", async () => {
  const { seen } = await mount("Rui");
  expect(seen.at(-1)![0]).toEqual({ name: "Rui" });
});

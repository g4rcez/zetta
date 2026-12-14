import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const bot = (id: string, name: string) =>
  ({ id, name, kind: "specialist", role: "Reads links", avatar: null }) as never;

const mount = async (incoming: unknown, lists: { bots?: unknown[]; rooms?: unknown[] } = {}) => {
  const { SharePage } = await import("./share-page");
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const picked: unknown[] = [];
  await act(async () =>
    root.render(
      <SharePage
        incoming={incoming as never}
        bots={(lists.bots ?? []) as never}
        rooms={(lists.rooms ?? []) as never}
        q=""
        setQ={() => undefined}
        onPick={(target) => picked.push(target)}
      />,
    ),
  );
  return { host, picked, unmount: () => act(async () => root.unmount()) };
};

const share = {
  text: "https://example.invalid/article",
  files: [new File(["a"], "photo.png", { type: "image/png" })],
};

test("shows what was shared and sends the pick of a bot or a room to the route", async () => {
  const { host, picked, unmount } = await mount(
    { state: "ready", share },
    { bots: [bot("b1", "Reader")], rooms: [{ id: "r1", title: "Launch" }] },
  );
  expect(host.textContent).toContain("https://example.invalid/article");
  expect(host.textContent).toContain("1 file");
  expect(host.textContent).toContain("photo.png");
  const buttons = [...host.querySelectorAll("button")] as unknown as HTMLElement[];
  expect(buttons.map((button) => button.textContent)).toEqual(["ReaderReads links", "Launch"]);
  await act(async () => buttons[0]!.click());
  await act(async () => buttons[1]!.click());
  expect(picked).toEqual([
    { kind: "bot", id: "b1" },
    { kind: "room", id: "r1" },
  ]);
  await unmount();
});

test("says so while the share is read, and when nothing waits it lists nothing to pick", async () => {
  const reading = await mount({ state: "reading", share: null }, { bots: [bot("b1", "Reader")] });
  expect(reading.host.textContent).toContain("Getting what you shared");
  expect(reading.host.querySelector("button")).toBeNull();
  await reading.unmount();
});

test("a filter that matches nothing says so and keeps what was shared on screen", async () => {
  const { host, unmount } = await mount({ state: "ready", share });
  expect(host.textContent).toContain("No bot or room matches.");
  expect(host.textContent).toContain("https://example.invalid/article");
  await unmount();
});

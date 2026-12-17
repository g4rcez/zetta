import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { createSettle } from "@/test-support/settle";
import { setupDom } from "../skills/dom-env";

const win = setupDom();
afterEach(() => {
  win.document.body.innerHTML = "";
});

const BOT = "00000000-0000-7000-8000-0000000000c1";
const SIGN_INS = "00000000-0000-7000-8000-0000000000c2";
const FILES = "00000000-0000-7000-8000-0000000000c3";
const OLD = "00000000-0000-7000-8000-0000000000c4";
let list: unknown;
let status = 200;
const posts: { path: string; body: unknown }[] = [];
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  if (init?.method === "POST") {
    posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
    return Response.json({ state: "restoring" }, { status: 202 });
  }
  if (url.pathname === `/api/bots/${BOT}/computer-copies`)
    return status === 200
      ? Response.json(list)
      : Response.json({ error: { code: "ACCESS_DENIED", message: "No." } }, { status });
  return Response.json({ error: { code: "TEST", message: url.pathname } }, { status: 500 });
}) as typeof fetch;

let client = new QueryClient();
const { track, settle } = createSettle(act, () => win.document.body.innerHTML);
globalThis.fetch = track(globalThis.fetch);
const text = () => win.document.body.textContent ?? "";
async function mount() {
  const { ComputerCopiesSection } = await import("./computer-copies-section");
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ComputerCopiesSection bot={{ id: BOT, name: "Dev" }} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return () => act(async () => root.unmount());
}
const buttons = () =>
  [...win.document.querySelectorAll("button")] as unknown as HTMLButtonElement[];
const button = () => buttons().find((b) => b.textContent === "Restore");
const click = (b: Element) =>
  act(async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never));
const groups = () =>
  [...win.document.querySelectorAll("fieldset")] as unknown as HTMLFieldSetElement[];
const radios = (group: HTMLFieldSetElement) =>
  [...group.querySelectorAll('input[type="radio"]')] as HTMLInputElement[];
const warning = () => win.document.querySelector('[role="note"]')?.textContent ?? "";

const copy = (id: string, series: "bot" | "shared", day: number, parts: object) => ({
  id,
  series,
  at: `2026-12-${day}T03:00:00.000Z`,
  kind: "daily",
  bytes: 3 * 1024 * 1024,
  files: "off",
  profile: "off",
  ...parts,
});
const answer = (extra: object = {}) => ({
  items: [
    copy(SIGN_INS, "bot", 12, { profile: "saved" }),
    copy(FILES, "shared", 11, { files: "saved" }),
    copy(OLD, "bot", 10, { files: "saved", profile: "saved" }),
  ],
  nextCursor: null,
  restoring: "no",
  lastRestore: null,
  lastSkip: { at: "2026-12-13T03:00:00.000Z", reason: "browser_open" },
  lastSharedSkip: { at: "2026-12-13T03:00:00.000Z", reason: "over_cap" },
  filesAccess: "on",
  filesRestore: "yes",
  sharedWith: ["Reviewer", "Writer"],
  sharedElsewhere: 1,
  ...extra,
});

test("two series are listed apart, and the files restore names the other bots before it is confirmed", async () => {
  status = 200;
  posts.length = 0;
  list = answer();
  const unmount = await mount();
  const [signIns, shared] = groups();
  expect(signIns!.querySelector("legend")!.textContent).toBe("Browser sign-ins of Dev");
  expect(shared!.querySelector("legend")!.textContent).toBe("Shared files");
  // "Leave as it is" plus the copies that hold that part: the older copy of the bot is in both.
  expect(radios(signIns!)).toHaveLength(3);
  expect(radios(shared!)).toHaveLength(3);
  expect(shared!.textContent).toContain("older copy, saved with this bot");
  expect(signIns!.textContent).toContain("the browser was open");
  expect(shared!.textContent).toContain("bigger than the size limit");
  expect(text()).toMatch(/3 MB/);
  // Nothing picked: nothing to restore.
  expect(button()).toBeUndefined();
  expect(warning()).toBe("");

  await click(radios(shared!)[1]!);
  expect(warning()).toContain("Reviewer and Writer");
  expect(warning()).toContain("1 bot in another workspace");
  await click(button()!);
  expect(posts).toEqual([]);
  expect(text()).toContain("The browser sign-ins stay as they are.");
  await click(
    buttons()
      .filter((b) => b.textContent === "Restore")
      .at(-1)!,
  );
  await settle();
  expect(posts).toEqual([
    { path: `/api/bots/${BOT}/computer-copies/restore`, body: { files: FILES } },
  ]);
  expect(text()).toContain("Restore started.");
  await unmount();
});

test("the sign-ins alone carry no warning; both parts are sent together", async () => {
  status = 200;
  posts.length = 0;
  list = answer();
  const unmount = await mount();
  const [signIns, shared] = groups();
  await click(radios(signIns!)[1]!);
  expect(warning()).toBe("");
  await click(button()!);
  expect(text()).toContain("The files stay as they are.");
  // A changed choice asks again.
  await click(radios(shared!)[2]!);
  expect(text()).not.toContain("The files stay as they are.");
  expect(warning()).toContain("Reviewer and Writer");
  await click(button()!);
  expect(text()).toContain("and the shared files back to");
  await click(
    buttons()
      .filter((b) => b.textContent === "Restore")
      .at(-1)!,
  );
  await settle();
  expect(posts.map((p) => p.body)).toEqual([{ profile: SIGN_INS, files: OLD }]);
  await unmount();
});

test("without code access there are only sign-ins, and the last restore says what it did", async () => {
  status = 200;
  list = answer({
    items: [copy(SIGN_INS, "bot", 12, { profile: "saved" })],
    filesAccess: "off",
    filesRestore: "yes",
    sharedWith: [],
    sharedElsewhere: 0,
    lastRestore: {
      at: "2026-12-12T04:00:00.000Z",
      profile: { copyId: SIGN_INS, copyAt: "2026-12-12T03:00:00.000Z" },
      outcome: "done",
    },
  });
  const unmount = await mount();
  expect(groups()).toHaveLength(1);
  expect(text()).not.toContain("Shared files");
  expect(text()).toContain("Browser sign-ins restored to the copy of");
  await unmount();
});

test("an administrator who does not own the folder sees the sign-ins and why the shared files are not offered", async () => {
  status = 200;
  list = answer({
    items: [
      copy(SIGN_INS, "bot", 12, { profile: "saved" }),
      copy(OLD, "shared", 11, { files: "saved" }),
    ],
    filesRestore: "no",
  });
  const unmount = await mount();
  expect(text()).toContain("Browser sign-ins");
  expect(text()).not.toContain("Shared files");
  expect(text()).toContain("only they can restore it");
  await unmount();
});

test("no copies yet says so, and a person who may not see them gets nothing", async () => {
  status = 200;
  list = answer({ items: [], lastSkip: null, lastSharedSkip: null });
  let unmount = await mount();
  expect(text()).toContain("No saved copies yet");
  await unmount();
  win.document.body.innerHTML = "";
  status = 403;
  unmount = await mount();
  expect(text()).toBe("");
  await unmount();
});

test("a list that cannot be loaded shows an alert, not an empty list", async () => {
  status = 500;
  list = answer();
  const unmount = await mount();
  expect(text()).not.toContain("No saved copies yet");
  expect(text()).not.toContain("Browser sign-ins of Dev");
  expect(win.document.querySelector('[role="alert"]')).not.toBeNull();
  await unmount();
});

test("one failed refresh during a restore keeps the saved copies on screen and says so", async () => {
  status = 200;
  list = answer({ restoring: "yes" });
  const unmount = await mount();
  expect(text()).toContain("Browser sign-ins of Dev");
  status = 500;
  // A refresh while a restore runs (the section reads the list again every 2 s; the test asks for it directly, because the
  // query library decides at import time that there is no window, so its timer does not run under this fake browser).
  await act(async () => void (await client.invalidateQueries()));
  await settle();
  expect(text()).toContain("Browser sign-ins of Dev");
  expect(text()).toContain("The list could not be refreshed. Showing the last one.");
  await unmount();
  status = 200;
});

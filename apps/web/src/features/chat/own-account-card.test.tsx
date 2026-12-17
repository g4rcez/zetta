// The card a person gets the first time a bot someone else owns would use their own account: four answers, each sent as it is.
import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { createSettle } from "@/test-support/settle";
import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
globalThis.fetch = (async () =>
  Response.json({ items: [], nextCursor: null })) as unknown as typeof fetch;
const { track, settle } = createSettle(act, () => win.document.body.innerHTML);
globalThis.fetch = track(globalThis.fetch);

const answers: [boolean, string | undefined][] = [];
const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  answers.length = 0;
});

async function mount(busy = false) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { OwnAccountCard, ownAccountApps } = await import("./own-account-card");
  const apps = ownAccountApps({ ownAccount: { plugins: ["Mail", "Calendar"] } })!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <OwnAccountCard
            asker={{ id: "b1", name: "Helper" }}
            apps={apps}
            busy={busy}
            onDecide={(approve, remember) => answers.push([approve, remember])}
          />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;
const click = (label: string) => act(async () => void button(label)!.click());

test("it names the bot and the apps, and says the owner's account is never used", async () => {
  await mount();
  const text = win.document.body.textContent ?? "";
  expect(text).toContain("Helper");
  expect(text).toContain("Mail, Calendar");
  expect(text).toContain("The account of its owner is never used for you.");
});

test("each of the four answers is sent as it is", async () => {
  await mount();
  await click("Allow once");
  await click("Always for this bot");
  await click("Always for all shared bots");
  await click("Skip");
  expect(answers).toEqual([
    [true, undefined],
    [true, "bot"],
    [true, "all"],
    [false, undefined],
  ]);
});

test("a card being answered takes no second answer", async () => {
  await mount(true);
  expect(button("Allow once")!.disabled).toBe(true);
  expect(button("Skip")!.disabled).toBe(true);
});

test("a held call that is not about the person's account is not this card", async () => {
  const { ownAccountApps } = await import("./own-account-card");
  expect(ownAccountApps({ calls: [] })).toBeUndefined();
  expect(ownAccountApps(undefined)).toBeUndefined();
});

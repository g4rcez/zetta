// A first run, walked through in the page against a fake server: what the conversation says, what it never says, and the checklist.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};
const storage = new Map<string, string>();
(globalThis as { sessionStorage?: unknown }).sessionStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
};
// The guide writes each line after a pause, except for a person who asked for less motion. The tests are that person, but for one.
let motion: "reduced" | "full" = "reduced";
const realMatchMedia = win.matchMedia?.bind(win);
(win as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
  matches: query.includes("prefers-reduced-motion") && motion === "reduced",
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
});
afterAll(() => {
  (win as unknown as { matchMedia: unknown }).matchMedia = realMatchMedia;
  delete (globalThis as { scrollTo?: () => void }).scrollTo;
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});
// After the window: React reads it when it loads, and typed input reaches React only then.
const { createRoot } = await import("react-dom/client");

const SETUP_KEY = "setup-key-for-test-only";
const PASSWORD = "a-password-for-test-only";
let account: "none" | "made" = "none";
/** Paths that fail the next time they are called, once each. */
const failing = new Set<string>();
const sent: { path: string; method: string }[] = [];
const chief = {
  id: "00000000-0000-7000-8000-000000000001",
  version: 1,
  kind: "chief",
  canEdit: true,
  name: "Zetta",
  description: "Your personal chief of staff.",
  harness: "fixture",
  model: null,
  personality: "",
  instructions: "",
  outputStyle: "default",
  outputStyleId: null,
  avatar: null,
};

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const { pathname, search } = new URL(String(input), "http://localhost");
  const method = init?.method ?? "GET";
  sent.push({ path: pathname, method });
  const ok = (v: unknown) => Response.json(v);
  if (failing.delete(`${method} ${pathname}`))
    return Response.json(
      // Not a 5xx: the page's reads try those a second time on their own.
      { error: { code: "TEST", message: "The server is restarting." } },
      { status: 409 },
    );
  if (pathname === "/api/identity/status")
    return ok(
      account === "made"
        ? { state: "active", userId: "u1", isAdmin: true, isRoot: true }
        : { state: "anonymous" },
    );
  if (pathname === "/api/identity/setup") return ok({ required: true });
  if (pathname === "/api/identity/setup/key") return ok({ ok: true });
  if (pathname === "/api/auth/sign-up/email") {
    account = "made";
    return ok({ user: { id: "u1" } });
  }
  if (pathname === "/api/installation")
    return ok({ networkMode: "local", publicUrl: null, onboarding: "pending" });
  const answered = answerBots(pathname + search, [chief], { method });
  if (answered) return answered;
  if (pathname === "/api/conversations") return ok({ items: [], nextCursor: null });
  if (pathname === "/api/conversations/bots") return ok({ bots: {} });
  if (pathname === "/api/folders") return ok({ items: [], nextCursor: null });
  if (pathname === "/api/harnesses") return ok({ items: [], nextCursor: null });
  if (pathname === "/api/preferences") return ok({ preferences: {} });
  return Response.json(
    { error: { code: "TEST", message: `unexpected ${pathname}` } },
    { status: 500 },
  );
}) as typeof fetch;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 80))));
const $ = <T,>(selector: string) => win.document.querySelector(selector) as unknown as T | null;
const text = () => win.document.body.textContent ?? "";
const log = () => $<Element>('[role="log"]')?.textContent ?? "";
const click = async (element: Element) => {
  await act(
    async () => void element.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};
const button = (label: string) => {
  // The newest one that can be pressed: an answered question card keeps its options, disabled.
  const found = [...win.document.querySelectorAll("button")].findLast(
    (b) => b.textContent?.trim() === label && !b.disabled,
  );
  if (!found) throw new Error(`no button "${label}" in: ${text().slice(0, 800)}`);
  return found as unknown as Element;
};
const press = (label: string) => click(button(label));
const type = async (name: string, value: string) => {
  const input = $<HTMLInputElement>(`input[name="${name}"]`);
  if (!input) throw new Error(`no field ${name} in: ${text().slice(0, 800)}`);
  const set = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }) as never);
  });
};
/** Sends a card's form. */
const submit = async (field: string) => {
  const form = $<Element>(`input[name="${field}"]`)!.closest("form")!;
  await act(
    async () =>
      void form.dispatchEvent(
        new win.Event("submit", { bubbles: true, cancelable: true }) as never,
      ),
  );
  await settle();
};
/** Writes a message in the chat's text box and sends it. */
const say = async (value: string) => {
  const { EditorView } = await import("@codemirror/view");
  const editor = $<HTMLElement>("form .cm-editor");
  const view = editor && EditorView.findFromDOM(editor);
  if (!view) throw new Error(`no text box in: ${text().slice(0, 800)}`);
  await act(
    async () =>
      void view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } }),
  );
  const form = editor.closest("form")!;
  await act(
    async () =>
      void form.dispatchEvent(
        new win.Event("submit", { bubbles: true, cancelable: true }) as never,
      ),
  );
  await settle();
};
const sendKey = async () => {
  await type("connection-key", SETUP_KEY);
  await submit("connection-key");
};
const sendPassword = async (password: string, confirm = password) => {
  await type("password", password);
  await type("confirm", confirm);
  await submit("password");
};
const count = () => /Setup\s*Step (\d+ of \d+)/.exec(text())?.[1];
const done = () => $<Element>('[role="progressbar"]')?.getAttribute("aria-valuenow");
const checklist = () => $<Element>('button[aria-controls="onboarding-steps"]')!;
const changeable = () =>
  [...win.document.querySelectorAll("#onboarding-steps li")]
    .filter((li) => li.querySelector("button"))
    .map((li) => li.textContent?.replace(/, done.*$/, ""));

async function mount(requested?: "account" | "identity" | "engine") {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { SidebarDataProvider } = await import("../chat/sidebar-data");
  const { InstallOnboarding } = await import("./install-onboarding");
  const { PreferencesProvider } = await import("../preferences/preferences");
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient as unknown as QueryClient}>
          <PreferencesProvider>
            <SidebarDataProvider>
              <InstallOnboarding requested={requested} />
            </SidebarDataProvider>
          </PreferencesProvider>
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/onboarding"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  await settle();
  return async () => {
    await act(async () => root.unmount());
    host.remove();
  };
}

beforeEach(() => {
  win.document.body.innerHTML = "";
  motion = "reduced";
  account = "none";
  sent.length = 0;
  failing.clear();
  storage.clear();
});

/** From the first question to the one after the account, answering as a person would. */
async function untilAccount() {
  await sendKey();
  await press("Only this computer");
  await say("Rita Root");
  await say("rita@example.invalid");
  await sendPassword(PASSWORD);
}

test("a first run is one conversation in the chat's own list and text box, that never repeats a secret", async () => {
  const unmount = await mount();
  expect(log()).toContain("I'll set up this server with you");
  expect(log()).toContain("Prove this is your server");
  expect(count()).toBe("1 of 7");
  // Nothing is finished yet: the bar counts what is done, not the step that is open.
  expect(done()).toBe("0");

  // Help is asked and answered in the conversation; a key typed as a message is not repeated.
  await say("Where do I find it?");
  expect(log()).toContain("ZETTA_SETUP_KEY");
  await say(SETUP_KEY);
  expect(win.document.body.innerHTML).not.toContain(SETUP_KEY);

  await sendKey();
  expect(log()).toContain("The setup key is accepted.");
  expect(log()).toContain("Who can reach Zetta?");
  expect(win.document.body.innerHTML).not.toContain(SETUP_KEY);
  expect(count()).toBe("2 of 7");
  expect(done()).toBe("1");
  // The quick answers are the chat's question card, in the guide's message.
  expect($('[role="log"] section[aria-label="Question"]')).not.toBeNull();

  // Not understood: the guide asks again, with a card that can still be answered.
  await say("everyone");
  expect(log()).toContain("I did not get that.");
  await press("Only this computer");
  expect(log()).toContain("You answered: Only this computer");
  expect(log()).toContain("Create your account");

  // A wrong answer gets a reply, and the question stays open.
  await say("R");
  expect(log()).toContain("A name needs at least 2 characters.");
  await say("Rita Root");
  await say("rita");
  expect(log()).toContain("That is not an e-mail address.");
  await say("rita@example.invalid");
  // The password has its own card; one typed as a message is not repeated.
  await say(PASSWORD);
  expect(log()).toContain("Type the password in the card above");
  expect(win.document.body.innerHTML).not.toContain(PASSWORD);
  await sendPassword("short", "short");
  expect(text()).toContain("At least 8 characters");
  await sendPassword(PASSWORD, "another-password");
  expect(text()).toContain("The two passwords are different");
  expect(sent.some((s) => s.path === "/api/auth/sign-up/email")).toBe(false);
  await sendPassword(PASSWORD);

  expect(log()).toContain("Rita Root");
  expect(log()).toContain("rita@example.invalid");
  expect(log()).toContain("Meet your Chief");
  expect(win.document.body.innerHTML).not.toContain(PASSWORD);
  expect(win.document.body.innerHTML).not.toContain("another-password");
  expect(JSON.stringify([...storage.values()])).not.toContain(PASSWORD);
  expect(JSON.stringify([...storage.values()])).not.toContain(SETUP_KEY);
  expect(count()).toBe("4 of 7");
  expect(done()).toBe("3");

  // The account exists: nothing before it can be changed, and there is no way back to it.
  await click(checklist());
  expect(changeable()).toEqual([]);
  await click(checklist());
  expect(text()).not.toContain("Previous question");

  await press("Keep Zetta");
  expect(log()).toContain("What should Zetta help you with?");
  await press("Keep: Your personal chief of staff.");
  expect(log()).toContain("Pick a picture for Zetta.");
  await press("Use this picture");
  expect(log()).toContain("What runs your Chief?");
  expect(count()).toBe("5 of 7");

  await click(checklist());
  expect(changeable()).toEqual(["Chief"]);
  await click(win.document.querySelector("#onboarding-steps li button") as unknown as Element);
  expect(count()).toBe("4 of 7");
  expect(log()).not.toContain("What runs your Chief?");

  // A new name is typed in the chat's text box.
  await say("Ada");
  expect(log()).toContain("What should Ada help you with?");
  await press("Keep: Your personal chief of staff.");
  await press("Use this picture");
  await press("Offline test");
  expect(log()).toContain("How should your Chief behave?");
  expect(log()).toContain("Offline test");
  // The interview asks in the same thread and is answered in the same text box: one list, one box.
  expect(log()).toContain("What is this bot for?");
  expect(win.document.querySelectorAll('[role="log"][aria-label]')).toHaveLength(1);
  expect(win.document.querySelectorAll(".cm-editor")).toHaveLength(1);
  expect(text()).toContain("Question 1 of 5");
  expect(text()).toContain("Save my Chief");
  await say("Plan my day");
  expect(log()).toContain("Plan my day");
  await unmount();
});

test("a refresh continues at the same question, with what was already said", async () => {
  let unmount = await mount();
  await sendKey();
  await press("Only this computer");
  await say("Rita Root");
  expect(log()).toContain("What is your e-mail address?");
  await unmount();

  unmount = await mount("account");
  expect(log()).toContain("Rita Root");
  expect(log()).toContain("What is your e-mail address?");
  await unmount();

  // After the account, the Chief's answers come back too.
  unmount = await mount("account");
  await say("rita@example.invalid");
  await sendPassword(PASSWORD);
  await say("Ada");
  expect(log()).toContain("What should Ada help you with?");
  await unmount();

  unmount = await mount("identity");
  expect(log()).toContain("What should Ada help you with?");
  await unmount();
});

test("when the step after sign-up fails, the account is kept and only that step is tried again", async () => {
  const unmount = await mount();
  failing.add("PATCH /api/installation");
  await untilAccount();
  expect(log()).toContain("The server is restarting.");
  expect(log()).not.toContain("Meet your Chief");
  // No password card for an account that already exists.
  expect($('input[name="confirm"]')).toBeNull();

  await press("Try again");
  expect(log()).toContain("Meet your Chief");
  expect(sent.filter((s) => s.path === "/api/auth/sign-up/email")).toHaveLength(1);
  await unmount();
});

test("a signed-in person whose setup cannot be read is offered another try, never the key", async () => {
  account = "made";
  failing.add("GET /api/bots");
  const unmount = await mount();
  expect(text()).toContain("Try again");
  expect(text()).not.toContain("Prove this is your server");
  await press("Try again");
  expect(log()).toContain("Meet your Chief");
  await unmount();
});

test("the guide writes its lines one at a time, and the card waits for the question", async () => {
  motion = "full";
  const unmount = await mount();
  expect(log()).toContain("Writing");
  expect(log()).not.toContain("Prove this is your server");
  expect($('input[name="connection-key"]')).toBeNull();
  // One line per pause: the next one starts only when the one before is on the page.
  for (const _ of [1, 2, 3])
    await act(async () => void (await new Promise((r) => setTimeout(r, 650))));
  expect(log()).toContain("I'll set up this server with you");
  expect(log()).toContain("Prove this is your server");
  expect(log()).not.toContain("Writing");
  expect($('input[name="connection-key"]')).not.toBeNull();
  await unmount();
});

import { afterEach, expect, test } from "bun:test";
import { EditorView } from "@codemirror/view";
import { act } from "react";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, {
  // CodeMirror checks `instanceof Window` when it measures the caret.
  Window: win.Window,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { Response } = await import("./response");
const { SetupActionsContext } = await import("./setup-actions");

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  await new Promise((done) => setTimeout(done, 20));
});

const message = (...questions: object[]) =>
  `Before I start.\n\n\`\`\`zetta:ask\n${JSON.stringify({ questions })}\n\`\`\``;
const day = { question: "Which day?", header: "Day", options: ["Tuesday", "Thursday"] };
const parts = {
  question: "Which parts?",
  header: "Parts",
  options: ["API", "Web"],
  mode: "multiple",
};

async function mount(
  text: string,
  { answer, chat = true }: { answer?: string; chat?: boolean } = {},
) {
  const sent: string[] = [];
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  const response = <Response text={text} askAnswer={answer} />;
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        {chat ? (
          <SetupActionsContext.Provider value={{ say: (t) => sent.push(t) }}>
            {response}
          </SetupActionsContext.Provider>
        ) : (
          response
        )}
      </QueryClientProvider>,
    ),
  );
  const el = host as unknown as HTMLElement;
  const button = (name: string) =>
    [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  return {
    el,
    sent,
    button,
    click: (name: string) => act(async () => button(name)!.click()),
    type: (index: number, value: string) =>
      act(async () => {
        const box = el.querySelectorAll(".cm-editor")[index] as HTMLElement;
        const view = EditorView.findFromDOM(box)!;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
      }),
  };
}

test("draws the question in the message, and one click on an option answers it once", async () => {
  const card = await mount(message(day));
  expect(card.el.textContent).toContain("Before I start.");
  expect(card.el.textContent).toContain("Which day?");
  expect(card.el.textContent).not.toContain("zetta:ask");
  expect(card.button("Send answer")).toBeUndefined();
  await card.click("Thursday");
  expect(card.sent).toEqual(["Thursday"]);
  expect(card.el.textContent).toContain("You answered: Thursday");
  expect(card.button("Tuesday")!.disabled).toBe(true);
});

test("several questions wait for Send answer and go as one message", async () => {
  const card = await mount(message(day, parts));
  await card.click("Tuesday");
  expect(card.button("Send answer")!.disabled).toBe(true);
  await card.click("API");
  await card.click("Web");
  expect(card.sent).toEqual([]);
  await card.click("Send answer");
  expect(card.sent).toEqual(["Day: Tuesday\n\nParts: API, Web"]);
});

test("sends typed words instead of an option", async () => {
  const card = await mount(message(day));
  await card.type(0, "Next week");
  await card.click("Send answer");
  expect(card.sent).toEqual(["Next week"]);
});

test("a question the person already answered stays closed and marks the pick", async () => {
  const card = await mount(message(day), { answer: "Tuesday" });
  expect(card.button("Tuesday")!.getAttribute("aria-pressed")).toBe("true");
  expect(card.button("Thursday")!.disabled).toBe(true);
  expect(card.el.querySelector(".cm-editor")).toBeNull();
  expect(card.el.textContent).toContain("You answered: Tuesday");
});

test("outside a chat the card only shows the question", async () => {
  const card = await mount(message(day), { chat: false });
  expect(card.button("Tuesday")!.disabled).toBe(true);
  expect(card.el.querySelector(".cm-editor")).toBeNull();
  expect(card.button("Send answer")).toBeUndefined();
});

test("a block that cannot be read shows as the code it is", async () => {
  const card = await mount('```zetta:ask\n{"questions":[]}\n```');
  expect(card.el.querySelector('section[aria-label="Question"]')).toBeNull();
  expect(card.el.textContent).toContain("questions");
});

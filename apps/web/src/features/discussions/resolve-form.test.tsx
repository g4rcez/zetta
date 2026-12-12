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
const { ResolveForm } = await import("./resolve-form");

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  await act(async () => void (await Promise.resolve()));
});

async function mount(work: "idle" | "working" = "idle") {
  const sent: string[] = [];
  let cancelled = 0;
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ResolveForm
          bots={[]}
          work={work}
          onSubmit={(outcome) => sent.push(outcome)}
          onCancel={() => void (cancelled += 1)}
        />
      </QueryClientProvider>,
    ),
  );
  const el = host as unknown as HTMLElement;
  const button = (name: string) =>
    [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
  return {
    el,
    sent,
    cancelled: () => cancelled,
    button,
    type: (value: string) =>
      act(async () => {
        const view = EditorView.findFromDOM(el.querySelector(".cm-editor") as HTMLElement)!;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
      }),
    submit: () =>
      act(async () =>
        el
          .querySelector("form")!
          .dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as never),
      ),
  };
}

test("it asks for the outcome on the page, with the chat's text box and no dialog", async () => {
  const form = await mount();
  expect(form.el.textContent).toContain("What was the outcome?");
  expect(form.el.querySelector(".cm-editor")).not.toBeNull();
  expect(win.document.querySelector('[role="dialog"], [data-component="modal"]')).toBeNull();
  expect(form.el.querySelector("form")?.getAttribute("aria-label")).toBe("Resolve");
});

test("Resolve waits for an outcome, and sends it trimmed", async () => {
  const form = await mount();
  expect(form.button("Resolve").hasAttribute("disabled")).toBe(true);
  await form.type("   ");
  expect(form.button("Resolve").hasAttribute("disabled")).toBe(true);
  await form.submit();
  expect(form.sent).toEqual([]);
  await form.type("  Shipped the launch page.  ");
  expect(form.button("Resolve").hasAttribute("disabled")).toBe(false);
  await form.submit();
  expect(form.sent).toEqual(["Shipped the launch page."]);
});

test("Cancel closes it without sending, and the button waits while the server answers", async () => {
  const form = await mount();
  await form.type("Done");
  await act(async () => form.button("Cancel").click());
  expect(form.cancelled()).toBe(1);
  expect(form.sent).toEqual([]);
  const working = await mount("working");
  await working.type("Done");
  const buttons = [...win.document.querySelectorAll("button")].filter(
    (b) => b.textContent?.trim() === "Resolve",
  );
  expect(buttons.at(-1)?.hasAttribute("disabled")).toBe(true);
});

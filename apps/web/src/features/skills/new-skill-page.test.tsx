import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "./dom-env";

const win = setupDom();
afterEach(() => {
  win.document.body.innerHTML = "";
});
globalThis.fetch = (async () =>
  Response.json({ check: { problems: [], warnings: [] } })) as unknown as typeof fetch;

const buttonLabelled = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

test("the new skill page holds the form and the zip import, and Cancel goes back to the list", async () => {
  const { NewSkillPage } = await import("./new-skill-page");
  let back = 0;
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NewSkillPage onBack={() => void back++} />
      </QueryClientProvider>,
    ),
  );
  const text = win.document.body.textContent ?? "";
  expect(win.document.querySelector("h1")?.textContent).toBe("New skill");
  expect(text).toContain("Import a skill folder (.zip)");
  expect(buttonLabelled("Save skill")).toBeDefined();
  expect(win.document.querySelector('input[type="file"]')).not.toBeNull();
  await act(
    async () =>
      void buttonLabelled("Cancel")!.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true }) as never,
      ),
  );
  expect(back).toBe(1);
  await act(async () => root.unmount());
});

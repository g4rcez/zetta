import { afterAll, afterEach, expect, test } from "bun:test";
import { waitFor } from "@zetta/core/wait-for";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { Outgoing } from "./composer";

const win = setupDom();
// A document is read with the browser's own FileReader, which takes only the browser's own File.
const { File, FileReader } = globalThis;
afterAll(() => void Object.assign(globalThis, { File, FileReader }));
Object.assign(globalThis, {
  File: win.File,
  FileReader: win.FileReader,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});
const { Composer } = await import("./composer");

/** The upload the server has not answered yet. */
let answer: ((response: Response) => void) | undefined;
globalThis.fetch = (async (input: URL | string) =>
  String(input).includes("/api/attachments")
    ? new Promise<Response>((resolve) => (answer = resolve))
    : Response.json({ items: [], nextCursor: null })) as typeof fetch;

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  answer = undefined;
});
const until = (check: () => boolean, message: string) =>
  waitFor(
    async () => {
      // React shows what changed when an `act` ends.
      await act(async () => {});
      return check();
    },
    { message },
  );

async function mountWith(file: File, sent: Outgoing[]) {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  const files = [file];
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Composer
          value="Read this"
          onChange={() => {}}
          placeholder="Message"
          bots={[]}
          busy={false}
          onSubmit={(o) => (sent.push(o), true)}
          onError={() => {}}
          incomingFiles={files}
        />
      </QueryClientProvider>,
    ),
  );
  await until(() => answer !== undefined, "the file was not uploaded");
  return host as unknown as HTMLElement;
}
const send = (host: HTMLElement) =>
  host.querySelector('[aria-label="Send"]') as unknown as HTMLButtonElement;
const uploaded = (name: string) =>
  Response.json({ attachment: { id: "a1", name, mimeType: "text/plain", size: 3 } });

test("a message waits for its text file, and then goes out with it", async () => {
  const sent: Outgoing[] = [];
  const host = await mountWith(new win.File(["abc"], "notes.txt", { type: "text/plain" }), sent);
  expect(send(host).hasAttribute("disabled")).toBe(true);
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Uploading");
  answer!(uploaded("notes.txt"));
  await until(() => !send(host).hasAttribute("disabled"), "Send stayed off");
  await act(async () => send(host).click());
  expect(sent.map((o) => o.attachmentIds)).toEqual([["a1"]]);
});

test("a message waits for its document", async () => {
  const host = await mountWith(new win.File(["%PDF"], "plan.pdf", { type: "application/pdf" }), []);
  expect(send(host).hasAttribute("disabled")).toBe(true);
  answer!(uploaded("plan.pdf"));
  await until(() => !send(host).hasAttribute("disabled"), "Send stayed off");
});

test("an upload that fails gives the message back", async () => {
  const host = await mountWith(new win.File(["abc"], "notes.txt", { type: "text/plain" }), []);
  answer!(Response.json({ error: { code: "NO", message: "no" } }, { status: 500 }));
  await until(() => !send(host).hasAttribute("disabled"), "Send stayed off");
});

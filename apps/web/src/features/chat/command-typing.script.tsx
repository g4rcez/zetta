// Run by `command-typing.test.ts` in its own process (see `mention-typing.script.tsx` for why). Prints one JSON line.
import { Window } from "happy-dom";

const win = new Window();
Object.assign(globalThis, {
  window: win,
  document: win.document,
  navigator: win.navigator,
  Node: win.Node,
  Element: win.Element,
  HTMLElement: win.HTMLElement,
  Window,
  MutationObserver: win.MutationObserver,
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  localStorage: win.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
process.env.__VARLOCK_ENV = JSON.stringify({
  settings: {},
  config: { NODE_ENV: { value: "test" }, ZETTA_SERVER_URL: { value: "http://api.test" } },
});
const BOT = "00000000-0000-7000-8000-000000000001";
// One skill whose name is also a command: it must not take Enter from the command.
globalThis.fetch = (async (input: URL | Request | string) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/skills"))
    return Response.json({ items: [{ name: "stop", description: "x" }], nextCursor: null });
  return Response.json({ items: [], nextCursor: null });
}) as unknown as typeof fetch;

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditorView } = await import("@codemirror/view");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { Composer } = await import("./composer");

const sent: { text: string; command?: string | undefined }[] = [];
function Box({ place }: { place: "chat" | "room" }) {
  const [v, setV] = useState("");
  return (
    <Composer
      minimal
      memory
      commands={place}
      busy
      skillBots={[BOT]}
      value={v}
      onChange={setV}
      // Not translated: the fixture box of a test.
      placeholder="Message"
      bots={[]}
      onError={() => {}}
      onSubmit={({ text, command }) => {
        sent.push({ text, ...(command ? { command } : {}) });
        setV("");
        return true;
      }}
    />
  );
}
const mount = async (place: "chat" | "room") => {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Box place={place} />
      </QueryClientProvider>,
    ),
  );
  return host as unknown as HTMLElement;
};
const contentOf = (host: HTMLElement) =>
  host.querySelector(".cm-content") as unknown as HTMLElement;
const viewOf = (host: HTMLElement) => EditorView.findFromDOM(contentOf(host) as never)!;
const textOf = (host: HTMLElement) => viewOf(host).state.doc.toString();
const type = async (host: HTMLElement, text: string) => {
  await act(async () => {
    const view = viewOf(host);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
      userEvent: "input.type",
    });
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 40))));
};
const press = async (host: HTMLElement, key: string) => {
  await act(async () => {
    contentOf(host).dispatchEvent(
      new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as never,
    );
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
};
const options = (host: HTMLElement) =>
  [...host.querySelectorAll("[role=option]")].map((o) => o.getAttribute("title"));
const hint = (host: HTMLElement) => host.querySelector("[aria-live=polite]")?.textContent ?? null;
const popup = (host: HTMLElement) => host.querySelector("[data-caret-popup]");

const out: Record<string, unknown> = {};
const chat = await mount("chat");

await type(chat, "/ta");
out.offered = options(chat);
// No layout here, so the popup falls back to its place above the box.
out.fallback = popup(chat)?.className.includes("bottom-full") ?? false;
await press(chat, "Enter");
out.picked = textOf(chat);

await type(chat, "/new");
out.creating = options(chat);
await type(chat, "/remind tomorrow");
out.hint = hint(chat);

await type(chat, "/tasks");
await press(chat, "Enter");
await type(chat, "/stop");
out.skillListed = options(chat).length;
await press(chat, "Enter");
out.sent = [...sent];

await type(chat, "hello /ta");
out.midSentence = options(chat);

const room = await mount("room");
await type(room, "/task Ship it");
out.roomHint = hint(room);
await type(room, "/g");
out.roomOffers = options(room);

console.log("RESULT " + JSON.stringify(out));
process.exit(0);

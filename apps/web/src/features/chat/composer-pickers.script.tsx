// Run by `composer-pickers.test.ts` in its own process (see `mention-typing.script.tsx` for why). Prints one JSON line.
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
const asked: string[] = [];
const memoryAsked: string[] = [];
// A bot with more skills than one page: only the server's search can find the one on page two.
globalThis.fetch = (async (input: URL | Request | string) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.pathname.endsWith("/skills")) {
    const q = url.searchParams.get("q") ?? "";
    asked.push(q);
    // Not translated: fixture skills of a test.
    const items = [{ name: q === "zebra" ? "zebra" : "alpha", description: q || "first page" }];
    return Response.json({ items, nextCursor: q ? null : "more" });
  }
  if (url.pathname === "/api/memory") {
    const label = url.searchParams.get("label") ?? "";
    memoryAsked.push(label);
    // Not translated: a fixture memory item of a test; its title and tags hold what was searched.
    const items = [
      {
        id: label || "first",
        title: label || "memory",
        howto: label ? `memory ${label}` : "memory first page",
        tags: [],
        status: "current",
        score: 50,
      },
    ];
    return Response.json({ items, nextCursor: label ? null : "more" });
  }
  return Response.json({ items: [], nextCursor: null });
}) as unknown as typeof fetch;

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditorView } = await import("@codemirror/view");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { RouterProvider, createMemoryHistory, createRootRoute, createRouter } =
  await import("@tanstack/react-router");
const { Composer } = await import("./composer");

function Box() {
  const [v, setV] = useState("");
  return (
    <Composer
      minimal
      memory
      busy={false}
      skillBots={[BOT]}
      value={v}
      onChange={setV}
      // Not translated: the fixture box of a test.
      placeholder="Message"
      bots={[]}
      onError={() => {}}
      onSubmit={() => true}
    />
  );
}
const host = win.document.createElement("div");
win.document.body.append(host);
const root = createRoot(host as unknown as Element);
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
// The memory group of the list links to the memory page, so it needs a router.
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};
const router = createRouter({
  routeTree: createRootRoute({ component: Box }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
await act(async () => {
  root.render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await router.load();
});
const box = host as unknown as HTMLElement;
const type = async (text: string) => {
  await act(async () => {
    const view = EditorView.findFromDOM(box.querySelector(".cm-content") as never)!;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
      userEvent: "input.type",
    });
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 60))));
};
const options = () =>
  [...box.querySelectorAll("[role=option]")].map((o) => o.getAttribute("title"));

const out: Record<string, unknown> = {};
await type("/");
out.first = options();
await type("/zebra");
out.searched = options();
out.asked = asked;
out.memoryAsked = memoryAsked;

console.log("RESULT " + JSON.stringify(out));
process.exit(0);

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import type { SharedItem, ZettaShell } from "../shell";
import { startLauncher } from "./app";

/** The launcher page run for real in a fake browser; the phone's native side is a stand-in that answers from memory. */
const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const body = html
  .slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"))
  .replace(/<script[^>]*><\/script>/, "");

const HOME = {
  id: "home",
  name: "home.example.invalid",
  kind: "remote",
  webOrigin: "https://home.example.invalid",
  apiOrigin: "https://home.example.invalid",
  lastOpenedAt: "2026-12-01T10:00:00.000Z",
};
const NEVER_OPENED = { ...HOME, lastOpenedAt: null };
const SHARED: SharedItem = { id: "s1", text: "https://example.invalid/an-article", files: [] };

function page(
  options: {
    servers?: unknown[];
    share?: SharedItem;
    shell?: Partial<ZettaShell>;
    back?: true;
  } = {},
) {
  const window = new Window({ url: "https://launcher.localhost/" });
  window.document.body.innerHTML = body;
  const document = window.document as unknown as Document;
  const visible = (id: string) => !document.getElementById(id)!.closest("[hidden]");
  const seen: string[] = [];
  const went: string[] = [];
  const stayed: string[] = [];
  const told: string[] = [];
  const look = () => seen.push(visible("page") ? "list" : "splash");
  look();
  /** Every answer of the phone takes a moment, and what the person sees meanwhile is written down. */
  const slowly = async <T>(value: T): Promise<T> => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    look();
    return value;
  };
  const shell: ZettaShell = {
    loadServers: () =>
      slowly({ json: JSON.stringify({ version: 1, servers: options.servers ?? [] }) }),
    saveServers: () => slowly(undefined),
    getJson: () => slowly({ status: 404, body: "" }),
    scan: () => slowly({ text: null }),
    getSettings: () => slowly({ lock: "off" as const, biometry: "face" as const }),
    setLock: () => slowly({ changed: true }),
    pendingShare: () => slowly({ item: options.share ?? null }),
    discardShare: () => slowly(undefined),
    giveShare: () => slowly(undefined),
    takeOpenRequest: () => slowly(null),
    shown: ({ view }) => slowly(undefined).then(() => void told.push(view)),
    ...options.shell,
  };
  const session = window.sessionStorage;
  if (options.back) session.setItem("zetta.started", "1");
  const started = startLauncher({
    shell,
    document,
    languages: ["en"],
    session,
    go: (url) => void went.push(url),
    stay: () => void stayed.push("stayed"),
    patienceMs: 20,
  });
  return { window, document, visible, seen, went, stayed, told, started };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("opening the phone app", () => {
  test("going back into the last server shows the splash and never the list", async () => {
    const app = page({ servers: [HOME] });
    await app.started;
    expect(app.went).toEqual(["https://home.example.invalid/"]);
    expect(new Set(app.seen)).toEqual(new Set(["splash"]));
    expect(app.visible("page")).toBe(false);
    expect(app.visible("boot")).toBe(true);
    expect(app.visible("boot-slow")).toBe(false);
  });

  test("with no server yet the list comes up once, complete, after the splash", async () => {
    const app = page();
    await app.started;
    expect(app.went).toEqual([]);
    expect(app.visible("boot")).toBe(false);
    expect(app.visible("empty")).toBe(true);
    expect(app.visible("lock-row")).toBe(true);
    expect(app.seen.slice(0, 5)).toEqual(["splash", "splash", "splash", "splash", "splash"]);
  });

  test("the phone is told what is on the screen, so it can take its own logo away", async () => {
    const resumed = page({ servers: [HOME] });
    await resumed.started;
    const first = page();
    await first.started;
    await wait(60);
    expect(resumed.told).toEqual(["splash"]);
    expect(first.told).toEqual(["list"]);
  });

  test("a server that was never opened is offered, not opened", async () => {
    const app = page({ servers: [NEVER_OPENED] });
    await app.started;
    expect(app.went).toEqual([]);
    expect(app.visible("servers")).toBe(true);
  });

  test("coming back to the servers shows the list", async () => {
    const app = page({ servers: [HOME], back: true });
    await app.started;
    expect(app.went).toEqual([]);
    expect(app.visible("servers")).toBe(true);
  });

  test("something shared goes to the only server, behind the splash", async () => {
    const app = page({ servers: [HOME], share: SHARED });
    await app.started;
    expect(app.went).toEqual(["https://home.example.invalid/share"]);
    expect(app.visible("page")).toBe(false);
  });

  test("a server that is slow to answer offers the list, and choosing it stops waiting", async () => {
    const app = page({ servers: [HOME] });
    await app.started;
    await wait(40);
    expect(app.visible("page")).toBe(false);
    expect(app.document.getElementById("boot-text")!.textContent).toBe(
      "home.example.invalid is taking long to answer.",
    );
    app.document.getElementById("boot-servers")!.click();
    expect(app.stayed).toEqual(["stayed"]);
    expect(app.visible("servers")).toBe(true);
    expect(app.visible("boot")).toBe(false);
  });

  test("swiping back from a server shows the list, not the splash it was left on", async () => {
    const app = page({ servers: [HOME] });
    await app.started;
    const event = new app.window.Event("pageshow");
    Object.assign(event, { persisted: true });
    app.window.dispatchEvent(event);
    expect(app.visible("servers")).toBe(true);
    expect(app.visible("boot")).toBe(false);
  });

  test("when the phone does not answer, the person still gets the list", async () => {
    const app = page({
      servers: [HOME],
      shell: { getSettings: () => Promise.reject(new Error("NO_ANSWER")) },
    });
    await expect(app.started).rejects.toThrow("NO_ANSWER");
    expect(app.visible("servers")).toBe(true);
  });

  test("tapping a server on the list shows the splash until its page is there", async () => {
    const app = page({ servers: [NEVER_OPENED] });
    await app.started;
    app.document.querySelector<HTMLButtonElement>("#servers button.open")!.click();
    await wait(10);
    expect(app.went).toEqual(["https://home.example.invalid/"]);
    expect(app.visible("page")).toBe(false);
  });
});

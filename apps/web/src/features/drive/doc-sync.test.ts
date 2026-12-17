import { describe, expect, test } from "bun:test";
import { DOC_CLOSE, DOC_TEXT, type DocServerMessage } from "@zetta/core/drive-doc";
import * as Y from "yjs";
import { backoff, createDocSync, type SocketLike } from "./doc-sync";

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

/** A socket the test drives: it records what is sent and says what the server says. */
function fakeSocket() {
  const sent: { t: string; u?: string; a?: string }[] = [];
  const s: SocketLike & { say(m: DocServerMessage): void; drop(code: number): void; open(): void } =
    {
      readyState: 0,
      send: (d) => void sent.push(JSON.parse(d)),
      close: () => void (s.readyState = 3),
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      say: (m) => s.onmessage?.({ data: JSON.stringify(m) }),
      drop: (code) => {
        s.readyState = 3;
        s.onclose?.({ code });
      },
      open: () => {
        s.readyState = 1;
        s.onopen?.();
      },
    };
  return { socket: s, sent };
}
/** A timer the test advances. */
function clock() {
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  let now = 0;
  return {
    setTimeout: (run: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (id: unknown) => void timers.delete(id as number),
    advance(ms: number) {
      now += ms;
      for (const [id, t] of timers) {
        if (t.at > now) continue;
        timers.delete(id);
        t.run();
      }
    },
    pending: () => timers.size,
  };
}
/** The server's state for a text. The same text is the same state: one starting document, as the server has one. */
const starts = new Map<string, Uint8Array>();
const serverState = (text: string) => {
  const have = starts.get(text);
  if (have) return have;
  const d = new Y.Doc();
  d.getText(DOC_TEXT).insert(0, text);
  const state = Y.encodeStateAsUpdate(d);
  starts.set(text, state);
  return state;
};
const hello = (text: string, role: "edit" | "read" = "edit"): DocServerMessage => ({
  t: "hello",
  self: "me",
  role,
  seq: 1,
  state: b64(serverState(text)),
});

function make(role: "edit" | "read" = "edit") {
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const t = clock();
  const log: string[] = [];
  const sync = createDocSync({
    url: () => "ws://x",
    user: { name: "Ana", color: "#336699", colorLight: "#33669933" },
    onStatus: (s) => log.push(`status:${s}`),
    onRole: (r) => log.push(`role:${r}`),
    onReady: () => log.push("ready"),
    onError: (c) => log.push(`error:${c}`),
    onReset: () => log.push("reset"),
    deps: {
      socket: () => {
        const f = fakeSocket();
        sockets.push(f);
        return f.socket;
      },
      setTimeout: t.setTimeout,
      clearTimeout: t.clearTimeout,
      random: () => 0.5,
    },
  });
  sync.start();
  const first = sockets[0]!;
  first.socket.open();
  first.socket.say(hello("Hello", role));
  return { sync, sockets, first, t, log };
}

describe("the backoff", () => {
  test("doubles up to a ceiling", () => {
    expect([0, 1, 2, 3, 10].map((n) => backoff(n, 0.5))).toEqual([500, 1000, 2000, 4000, 10000]);
  });
});

describe("a document's side of the sync", () => {
  test("it starts from the server's state and says so, with the person's name for the others", () => {
    const { sync, log, first } = make();
    expect(sync.text.toString()).toBe("Hello");
    expect(log).toEqual(["role:edit", "status:live", "ready"]);
    // Where this person is goes out at once so the others see them.
    expect(first.sent.some((m) => m.t === "aware")).toBe(true);
    expect(sync.awareness.getLocalState()).toMatchObject({
      user: { name: "Ana", color: "#336699", colorLight: "#33669933" },
    });
  });

  test("a burst of typing leaves as one merged update that rebuilds the same text elsewhere", () => {
    const { sync, first, t } = make();
    first.sent.length = 0;
    sync.text.insert(5, "!");
    sync.text.insert(6, "!");
    sync.text.insert(7, "!");
    expect(first.sent.filter((m) => m.t === "update")).toHaveLength(0);
    t.advance(100);
    const updates = first.sent.filter((m) => m.t === "update");
    expect(updates).toHaveLength(1);
    const other = new Y.Doc();
    Y.applyUpdate(other, serverState("Hello"));
    Y.applyUpdate(other, unb64(updates[0]!.u!));
    expect(other.getText(DOC_TEXT).toString()).toBe("Hello!!!");
  });

  test("what others typed is applied, and is not sent back", () => {
    const { sync, first, t } = make();
    first.sent.length = 0;
    const other = new Y.Doc();
    Y.applyUpdate(other, serverState("Hello"));
    const before = Y.encodeStateVector(other);
    other.getText(DOC_TEXT).insert(0, ">> ");
    first.socket.say({ t: "update", u: b64(Y.encodeStateAsUpdate(other, before)), from: "x" });
    t.advance(500);
    expect(sync.text.toString()).toBe(">> Hello");
    expect(first.sent.filter((m) => m.t === "update")).toHaveLength(0);
  });

  test("a reader's changes are not sent, and what was typed offline goes after it reconnects, as only what the server lacks", () => {
    const reader = make("read");
    reader.first.sent.length = 0;
    reader.sync.text.insert(0, "nope");
    reader.t.advance(500);
    expect(reader.first.sent.filter((m) => m.t === "update")).toHaveLength(0);

    const { sync, sockets, first, t, log } = make();
    first.socket.drop(1006);
    expect(log).toContain("status:offline");
    // Typing while offline stays in the document.
    sync.text.insert(5, " offline");
    t.advance(1000);
    expect(sockets).toHaveLength(2);
    const second = sockets[1]!;
    second.socket.open();
    // The server in the meantime got a change from someone else.
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, serverState("Hello"));
    theirs.getText(DOC_TEXT).insert(0, "[B] ");
    second.socket.say({
      t: "hello",
      self: "me",
      role: "edit",
      seq: 3,
      state: b64(Y.encodeStateAsUpdate(theirs)),
    });
    expect(sync.text.toString()).toContain("[B] ");
    expect(sync.text.toString()).toContain(" offline");
    const back = second.sent.filter((m) => m.t === "update");
    expect(back).toHaveLength(1);
    // What goes back holds the offline edit and not the whole document again.
    const check = new Y.Doc();
    Y.applyUpdate(check, Y.encodeStateAsUpdate(theirs));
    Y.applyUpdate(check, unb64(back[0]!.u!));
    expect(check.getText(DOC_TEXT).toString()).toBe(sync.text.toString());
    expect(back[0]!.u!.length).toBeLessThan(b64(Y.encodeStateAsUpdate(sync.doc)).length);
  });

  test("closed for no access it stops and says so; asked to reopen it comes back at once", () => {
    const denied = make();
    denied.first.socket.drop(DOC_CLOSE.noAccess);
    expect(denied.log).toContain("status:denied");
    denied.t.advance(60_000);
    expect(denied.sockets).toHaveLength(1);

    const reopen = make();
    reopen.first.socket.drop(DOC_CLOSE.reopen);
    reopen.t.advance(0);
    expect(reopen.sockets).toHaveLength(2);
  });

  test("a refused edit leaves the page to start again from the server's text", () => {
    const { first, log } = make();
    first.socket.say({ t: "error", code: "TOO_LARGE" });
    first.socket.say({ t: "reload" });
    expect(log).toContain("error:TOO_LARGE");
    expect(log).toContain("reset");
  });

  test("stopping lets go of the timers and the socket", () => {
    const { sync, t, first } = make();
    sync.text.insert(0, "x");
    sync.stop();
    expect(first.socket.readyState).toBe(3);
    expect(t.pending()).toBe(0);
  });
});

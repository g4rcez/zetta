import {
  DOC_CLOSE,
  DOC_TEXT,
  type DocClientMessage,
  type DocErrorCode,
  type DocRole,
  type DocServerMessage,
} from "@zetta/core/drive-doc";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";

/** `denied`: the server said this person may not open the document; it is not retried. */
export type SyncStatus = "connecting" | "live" | "offline" | "denied";

/** The part of a WebSocket this uses, so a test can stand in for it. */
export type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
};
export type SyncDeps = {
  socket: (url: string) => SocketLike;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  random: () => number;
};
const OPEN = 1;
/** How long a burst of keystrokes waits to leave as one update, and a cursor move as one position. */
export const SEND_MS = 80;
export const BACKOFF_MS = { first: 500, max: 10_000 } as const;
/** The wait before the next try: it doubles each time up to a ceiling, with a little jitter so a restart is not met by every tab at once. */
export const backoff = (attempt: number, random: number) =>
  Math.round(Math.min(BACKOFF_MS.max, BACKOFF_MS.first * 2 ** attempt) * (0.75 + random * 0.5));

const REMOTE = "remote";
const realDeps = (): SyncDeps => ({
  socket: (url) => new WebSocket(url) as unknown as SocketLike,
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  random: Math.random,
});
const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (const byte of bytes) s += String.fromCharCode(byte);
  return btoa(s);
};
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
/** An update that changes nothing is two bytes. */
const isEmpty = (update: Uint8Array) => update.length <= 2;

export type DocSync = ReturnType<typeof createDocSync>;

/**
 * One person's side of a document: a Yjs document that is the text, the socket that keeps it equal to everyone else's, and where the
 * others are. What is typed is kept in the document at once and sent a moment later, merged; while the socket is down it waits and goes
 * when it is back, as only what the server lacks. The page binds the editor to `text` and `awareness`.
 */
export function createDocSync(options: {
  url: () => string;
  /** Who this person is to the others: the name and the colour of their cursor. */
  user: { name: string; color: string; colorLight: string };
  onStatus: (status: SyncStatus) => void;
  onRole: (role: DocRole) => void;
  /** The state arrived: the editor can start. */
  onReady: () => void;
  /** The server refused something (too large, not allowed). */
  onError: (code: DocErrorCode) => void;
  /** The text this person had was refused and cannot be kept: start again from the server's. */
  onReset: () => void;
  deps?: Partial<SyncDeps>;
}) {
  const deps = { ...realDeps(), ...options.deps };
  const doc = new Y.Doc();
  const text = doc.getText(DOC_TEXT);
  const awareness = new Awareness(doc);
  awareness.setLocalStateField("user", options.user);
  let socket: SocketLike | undefined;
  let role: DocRole = "read";
  let ready = false;
  let status: SyncStatus = "connecting";
  let attempt = 0;
  let retry: unknown;
  let stopped = false;
  /** Edits made and not yet sent, merged. */
  let pending: Uint8Array | undefined;
  let sendTimer: unknown;
  let awareTimer: unknown;
  let refused = false;

  const set = (next: SyncStatus) => {
    if (status === next) return;
    status = next;
    options.onStatus(next);
  };
  const live = () => socket?.readyState === OPEN && ready;
  const send = (m: DocClientMessage) => socket?.send(JSON.stringify(m));

  function flush() {
    sendTimer = undefined;
    if (!pending || !live() || role !== "edit") return;
    const update = pending;
    pending = undefined;
    send({ t: "update", u: b64(update) });
  }
  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE || role !== "edit") return;
    pending = pending ? Y.mergeUpdates([pending, update]) : update;
    if (!sendTimer && live()) sendTimer = deps.setTimeout(flush, SEND_MS);
  };
  doc.on("update", onUpdate);

  const onAwareness = (
    change: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === REMOTE || !live()) return;
    const changed = [...change.added, ...change.updated, ...change.removed].filter(
      (id) => id === doc.clientID,
    );
    if (!changed.length || awareTimer) return;
    awareTimer = deps.setTimeout(() => {
      awareTimer = undefined;
      if (live()) send({ t: "aware", a: b64(encodeAwarenessUpdate(awareness, [doc.clientID])) });
    }, SEND_MS);
  };
  awareness.on("update", onAwareness);

  function hello(m: Extract<DocServerMessage, { t: "hello" }>) {
    role = m.role;
    options.onRole(role);
    const state = unb64(m.state);
    // What the server has is applied; what this side has that the server lacks (typed while it was away) goes back.
    const before = Y.encodeStateVector(doc);
    if (state.length) Y.applyUpdate(doc, state, REMOTE);
    ready = true;
    if (role === "edit") {
      const lacking = Y.encodeStateAsUpdate(doc, Y.encodeStateVectorFromUpdate(state));
      if (!isEmpty(lacking) && (pending || before.length > 1))
        send({ t: "update", u: b64(lacking) });
      pending = undefined;
    } else pending = undefined;
    send({ t: "aware", a: b64(encodeAwarenessUpdate(awareness, [doc.clientID])) });
    set("live");
    options.onReady();
  }

  function message(m: DocServerMessage) {
    if (m.t === "hello") return hello(m);
    if (m.t === "update") return void Y.applyUpdate(doc, unb64(m.u), REMOTE);
    if (m.t === "aware") return void applyAwarenessUpdate(awareness, unb64(m.a), REMOTE);
    if (m.t === "reload") {
      // The server rebuilt the document: if a refused edit is still in this one, it is let go and the page starts again from the server's.
      if (refused) return void options.onReset();
      return void socket?.close();
    }
    if (m.t === "error") {
      if (m.code === "TOO_LARGE" || m.code === "INVALID") refused = true;
      options.onError(m.code);
    }
  }

  function open() {
    if (stopped) return;
    set("connecting");
    ready = false;
    const next = deps.socket(options.url());
    socket = next;
    next.onopen = () => {
      if (socket !== next) return;
      attempt = 0;
    };
    next.onmessage = (event) => {
      if (socket !== next || typeof event.data !== "string") return;
      try {
        message(JSON.parse(event.data) as DocServerMessage);
      } catch {
        /* a frame that is not one of ours is ignored */
      }
    };
    next.onclose = (event) => {
      if (socket !== next) return;
      socket = undefined;
      ready = false;
      if (stopped) return;
      if (event.code === DOC_CLOSE.noAccess) {
        set("denied");
        return;
      }
      set("offline");
      const wait = event.code === DOC_CLOSE.reopen ? 0 : backoff(attempt++, deps.random());
      retry = deps.setTimeout(open, wait);
    };
    next.onerror = () => {
      /* the close that follows decides what to do */
    };
  }

  return {
    doc,
    text,
    awareness,
    status: () => status,
    role: () => role,
    start() {
      stopped = false;
      open();
    },
    /** Closes the socket and lets the document go. What was not sent is lost with the page. */
    stop() {
      stopped = true;
      deps.clearTimeout(retry);
      deps.clearTimeout(sendTimer);
      deps.clearTimeout(awareTimer);
      doc.off("update", onUpdate);
      awareness.off("update", onAwareness);
      awareness.destroy();
      socket?.close();
      socket = undefined;
      doc.destroy();
    },
    /** Sends what is waiting now (a test, or the page closing). */
    flush,
  };
}

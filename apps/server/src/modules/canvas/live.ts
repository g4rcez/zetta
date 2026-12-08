// The live side of a board (docs/decisions/creative-canvas.md): who has it open, what they are doing, and the changes everyone sees.
//
// A saved change is broadcast to every socket of the board on this server and, over a link (Postgres NOTIFY, see
// events/pg-signals.ts), to the other servers. Presence (cursor, selection, who is typing) lives only here, in memory, and is never saved.
// A NOTIFY holds about 8 KB: a change that does not fit goes to the other servers as `reload` ("load the board again").
import { uuidv7 } from "@zetta/core/uuid";
import {
  CANVAS_CLOSE,
  presenceColor,
  type CanvasPresence,
  type CanvasRole,
  type CanvasServerMessage,
} from "@zetta/core/canvas";

type RelayBody =
  | { k: "msg"; canvasId: string; msg: CanvasServerMessage }
  | { k: "presence"; canvasId: string; entry: CanvasPresence }
  | { k: "leave"; canvasId: string; connId: string }
  | { k: "refresh"; canvasId: string };
/** What a link carries between servers. */
export type CanvasRelay = { v: 1; from: string } & RelayBody;
export type CanvasLink = { send(message: CanvasRelay): void };

export type CanvasSocket = { send(text: string): void; close(code: number, reason: string): void };
export type CanvasConn = {
  id: string;
  canvasId: string;
  userId: string;
  name: string;
  role: CanvasRole;
  socket: CanvasSocket;
};

/** Stays under the 8000 bytes of a NOTIFY with room for the envelope. */
export const MAX_RELAY_BYTES = 6_500;
/** A remote entry that is not refreshed within this long belongs to a server that is gone. */
const REMOTE_TTL_MS = 30_000;
const HEARTBEAT_MS = 10_000;

type Entry = { entry: CanvasPresence; at: number; remote: boolean };

export type CanvasHub = ReturnType<typeof createCanvasHub>;

export function createCanvasHub(options: { delayMs?: number; now?: () => number } = {}) {
  const id = uuidv7();
  const delayMs = options.delayMs ?? 50;
  const now = options.now ?? (() => Date.now());
  const conns = new Map<string, Map<string, CanvasConn>>();
  const presence = new Map<string, Map<string, Entry>>();
  const dirty = new Map<string, Set<string>>();
  let link: CanvasLink | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const relay = (m: RelayBody) => {
    try {
      link?.send({ v: 1, from: id, ...m });
    } catch {
      /* the other servers catch up on their next load of the board */
    }
  };
  const deliver = (canvasId: string, msg: CanvasServerMessage, exceptConnId?: string) => {
    const text = JSON.stringify(msg);
    for (const conn of conns.get(canvasId)?.values() ?? []) {
      if (conn.id === exceptConnId) continue;
      try {
        conn.socket.send(text);
      } catch {
        /* a socket that cannot be written to is closed by its own handler */
      }
    }
  };
  const peers = (canvasId: string): CanvasPresence[] =>
    [...(presence.get(canvasId)?.values() ?? [])].map((p) => p.entry);

  function flush() {
    flushTimer = undefined;
    for (const [canvasId, changed] of dirty) {
      deliver(canvasId, { type: "presence", people: peers(canvasId) });
      for (const connId of changed) {
        const entry = presence.get(canvasId)?.get(connId);
        if (entry && !entry.remote) relay({ k: "presence", canvasId, entry: entry.entry });
      }
    }
    dirty.clear();
  }
  function touch(canvasId: string, connId: string | null) {
    const set = dirty.get(canvasId) ?? new Set<string>();
    if (connId) set.add(connId);
    dirty.set(canvasId, set);
    if (flushTimer) return;
    if (delayMs <= 0) return void queueMicrotask(flush);
    flushTimer = setTimeout(flush, delayMs);
    flushTimer.unref?.();
  }

  function tick() {
    const t = now();
    for (const [canvasId, entries] of presence) {
      for (const [connId, e] of entries) {
        if (e.remote && t - e.at > REMOTE_TTL_MS) {
          entries.delete(connId);
          touch(canvasId, null);
        } else if (!e.remote) relay({ k: "presence", canvasId, entry: e.entry });
      }
      if (!entries.size) presence.delete(canvasId);
    }
    if (!presence.size && heartbeat) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
  }
  const beat = () => {
    if (heartbeat) return;
    heartbeat = setInterval(tick, HEARTBEAT_MS);
    heartbeat.unref?.();
  };

  return {
    id,
    link(next: CanvasLink | undefined) {
      link = next;
    },

    /** A socket opened the board: it is listed among the people there, and everyone is told. */
    join(conn: CanvasConn) {
      const set = conns.get(conn.canvasId) ?? new Map<string, CanvasConn>();
      set.set(conn.id, conn);
      conns.set(conn.canvasId, set);
      const entries = presence.get(conn.canvasId) ?? new Map<string, Entry>();
      entries.set(conn.id, {
        remote: false,
        at: now(),
        entry: {
          connId: conn.id,
          userId: conn.userId,
          name: conn.name,
          color: presenceColor(conn.userId),
          role: conn.role,
          cursor: null,
          selected: [],
          editing: null,
        },
      });
      presence.set(conn.canvasId, entries);
      beat();
      touch(conn.canvasId, conn.id);
    },

    leave(conn: Pick<CanvasConn, "id" | "canvasId">) {
      const set = conns.get(conn.canvasId);
      if (!set?.delete(conn.id)) return;
      if (!set.size) conns.delete(conn.canvasId);
      presence.get(conn.canvasId)?.delete(conn.id);
      if (!presence.get(conn.canvasId)?.size) presence.delete(conn.canvasId);
      relay({ k: "leave", canvasId: conn.canvasId, connId: conn.id });
      touch(conn.canvasId, null);
    },

    /** What the person does on the board (cursor, selection, the note they type in). */
    update(
      conn: Pick<CanvasConn, "id" | "canvasId">,
      patch: Partial<Pick<CanvasPresence, "cursor" | "selected" | "editing">>,
    ) {
      const entry = presence.get(conn.canvasId)?.get(conn.id);
      if (!entry) return;
      entry.entry = { ...entry.entry, ...patch };
      touch(conn.canvasId, conn.id);
    },

    /** Everyone with the board open, on this server or another. */
    peers,
    connections: (canvasId: string) => [...(conns.get(canvasId)?.values() ?? [])],

    /** Sends a message to every socket of the board here and on the other servers. `except` is the socket that made it, for what it already shows. */
    broadcast(canvasId: string, msg: CanvasServerMessage, except?: string) {
      deliver(canvasId, msg, except);
      const small = JSON.stringify(msg).length <= MAX_RELAY_BYTES;
      relay({ k: "msg", canvasId, msg: small ? msg : { type: "reload" } });
    },

    /** The access of the board changed (sharing, deletion): its sockets close and open again, and each gets the role it has now. */
    refresh(canvasId: string) {
      for (const conn of conns.get(canvasId)?.values() ?? [])
        try {
          conn.socket.close(CANVAS_CLOSE.reopen, "Reopen the canvas.");
        } catch {
          /* already closed */
        }
      relay({ k: "refresh", canvasId });
    },

    /** What another server relayed. Its own messages come back through the same channel and are ignored. */
    receive(message: unknown) {
      const m = message as Partial<CanvasRelay> | null;
      if (!m || m.v !== 1 || m.from === id || typeof m.canvasId !== "string") return;
      if (m.k === "msg" && m.msg) deliver(m.canvasId, m.msg);
      else if (m.k === "presence" && m.entry) {
        const entries = presence.get(m.canvasId) ?? new Map<string, Entry>();
        entries.set(m.entry.connId, { entry: m.entry, at: now(), remote: true });
        presence.set(m.canvasId, entries);
        if (conns.has(m.canvasId)) beat();
        touch(m.canvasId, null);
      } else if (m.k === "leave" && m.connId) {
        if (presence.get(m.canvasId)?.delete(m.connId)) touch(m.canvasId, null);
      } else if (m.k === "refresh") {
        for (const conn of conns.get(m.canvasId)?.values() ?? [])
          try {
            conn.socket.close(CANVAS_CLOSE.reopen, "Reopen the canvas.");
          } catch {
            /* already closed */
          }
      }
    },

    /** Tells every open board to load again: relayed changes may have been lost (the link to the other servers was down). */
    reloadAll() {
      for (const canvasId of conns.keys()) deliver(canvasId, { type: "reload" });
    },

    /** Runs what the timers run: expires the entries of servers that went quiet. Tests call it with their own clock. */
    tick,
    /** Stops the timers. */
    stop() {
      if (flushTimer) clearTimeout(flushTimer);
      if (heartbeat) clearInterval(heartbeat);
      flushTimer = heartbeat = undefined;
    },
  };
}

/**
 * A per-socket limit, so one tab cannot flood the others: `ephemeral` (cursors, drags, selection) and `saved` (changes that write) each
 * get their own number of messages per second. Ephemeral messages over the limit are dropped; a saved one is refused with an error.
 */
export function createLimiter(
  limits: { ephemeral: number; saved: number } = { ephemeral: 60, saved: 30 },
  now: () => number = () => Date.now(),
) {
  let windowStart = now();
  const counts = { ephemeral: 0, saved: 0 };
  return (kind: "ephemeral" | "saved") => {
    const t = now();
    if (t - windowStart >= 1000) {
      windowStart = t;
      counts.ephemeral = 0;
      counts.saved = 0;
    }
    return ++counts[kind] <= limits[kind];
  };
}

const holder = globalThis as { zettaCanvasHub?: CanvasHub };
/** One hub per process, like the event bus: a hot reload must not leave sockets on an old one. */
export const canvasHub: CanvasHub = (holder.zettaCanvasHub ??= createCanvasHub());

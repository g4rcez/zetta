// The live side of a document (plans/035 b): who has it open, the edits they make and where each one is typing.
//
// Every accepted edit is kept first (doc_update) and then shown to the other sockets of the document on this server. To the other servers
// goes only the number of the edit: they read it from the database, so an edit of any size reaches them and nothing depends on the size of
// a NOTIFY. Where people are (their cursors) is not kept anywhere: it travels as it is, and a client drops one it has not heard of for 30
// seconds. A document is held in memory only while someone has it open, and its text is written to the file a few seconds after the last edit.
import { DOC_CLOSE, type DocServerMessage } from "@zetta/core/drive-doc";
import { uuidv7 } from "@zetta/core/uuid";
import { tenant } from "@zetta/db";
import * as Y from "yjs";
import { AccessError, type ActiveActor } from "../identity/access";
import { DOC_TEXT, MAX_DOC_BYTES, MAX_UPDATE_BYTES, type DocAccess, type Docs } from "./docs";

export { DOC_CLOSE, type DocServerMessage };

type RelayBody =
  | { k: "upd"; docId: string; seq: number }
  | { k: "aware"; docId: string; connId: string; a: string };
export type DocRelay = { v: 1; from: string } & RelayBody;
export type DocLink = { send(message: DocRelay): void };

export type DocSocket = { send(text: string): void; close(code: number, reason: string): void };
export type DocConn = {
  id: string;
  docId: string;
  actor: ActiveActor;
  name: string;
  role: "edit" | "read";
  socket: DocSocket;
  /** Messages per second this socket may send (edits and where it is). */
  limit: (kind: "edit" | "aware") => boolean;
};

/** Where a client's position is carried between servers: a position is small, anything bigger is dropped. */
const MAX_AWARE_BYTES = 4_000;
/** An edit stays in memory this long before its text is written to the file. */
const SNAPSHOT_AFTER_MS = 4_000;
/** A document nobody has open is let go this long after the last socket left. */
const KEEP_MS = 60_000;
/** How often the access of every open socket is checked again (a share was removed, the file was deleted). */
const RECHECK_MS = 30_000;
/** An edit this large is checked against a copy first: it is the one that could push the text over its limit. */
const CHECK_COPY_BYTES = 16 * 1024;

type Room = {
  docId: string;
  workspaceId: string;
  doc: Y.Doc;
  seq: number;
  conns: Map<string, DocConn>;
  queue: Promise<unknown>;
  timer?: ReturnType<typeof setTimeout> | undefined;
  idle?: ReturnType<typeof setTimeout> | undefined;
  lastUser: string | null;
  dirtySeq: number;
};

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const textBytes = (doc: Y.Doc) => Buffer.byteLength(doc.getText(DOC_TEXT).toString(), "utf8");

export type DocHub = ReturnType<typeof createDocHub>;

export function createDocHub(options: { now?: () => number; snapshotMs?: number } = {}) {
  const id = uuidv7();
  const snapshotMs = options.snapshotMs ?? SNAPSHOT_AFTER_MS;
  const rooms = new Map<string, Room>();
  let docs: Docs | undefined;
  let link: DocLink | undefined;
  let recheckTimer: ReturnType<typeof setInterval> | undefined;

  const relay = (m: RelayBody) => {
    try {
      link?.send({ v: 1, from: id, ...m });
    } catch {
      /* the other servers read what they missed when they next open the document */
    }
  };
  const send = (conn: DocConn, msg: DocServerMessage) => {
    try {
      conn.socket.send(JSON.stringify(msg));
    } catch {
      /* a socket that cannot be written to is closed by its own handler */
    }
  };
  const deliver = (room: Room, msg: DocServerMessage, exceptConnId?: string) => {
    const text = JSON.stringify(msg);
    for (const conn of room.conns.values()) {
      if (conn.id === exceptConnId) continue;
      try {
        conn.socket.send(text);
      } catch {
        /* closed by its own handler */
      }
    }
  };
  /** Runs `work` in the document's workspace, one at a time per document: edits are kept in the order they were accepted. */
  const inRoom = <T>(room: Room, work: () => Promise<T>): Promise<T> => {
    const next = room.queue.then(() => tenant.run(room.workspaceId, work));
    room.queue = next.catch(() => undefined);
    return next;
  };

  async function snapshotNow(room: Room, force = false) {
    clearTimeout(room.timer);
    room.timer = undefined;
    if (!docs) return;
    const seq = room.seq;
    if (!force && room.dirtySeq === 0) return;
    const text = room.doc.getText(DOC_TEXT).toString();
    room.dirtySeq = 0;
    try {
      await inRoom(room, () => docs!.snapshot(room.docId, text, seq, room.lastUser, force));
    } catch {
      // Kept for the next try: the edits are in the database either way.
      room.dirtySeq = seq;
    }
  }
  function later(room: Room) {
    room.dirtySeq = room.seq;
    if (room.timer) return;
    room.timer = setTimeout(() => void snapshotNow(room), snapshotMs);
    room.timer.unref?.();
  }
  const drop = (room: Room) => {
    clearTimeout(room.timer);
    clearTimeout(room.idle);
    room.doc.destroy();
    rooms.delete(room.docId);
    if (!rooms.size && recheckTimer) {
      clearInterval(recheckTimer);
      recheckTimer = undefined;
    }
  };
  function keepOrDrop(room: Room) {
    if (room.conns.size) return;
    // The last person left: the text goes to the file now, and the document is let go if nobody comes back.
    void snapshotNow(room).finally(() => {
      room.idle = setTimeout(() => {
        if (!room.conns.size) drop(room);
      }, KEEP_MS);
      room.idle.unref?.();
    });
  }

  async function load(docId: string, workspaceId: string): Promise<Room> {
    const have = rooms.get(docId);
    if (have) {
      clearTimeout(have.idle);
      return have;
    }
    const loaded = await docs!.state(docId);
    const doc = new Y.Doc();
    if (loaded.state.length) Y.applyUpdate(doc, loaded.state);
    const room: Room = {
      docId,
      workspaceId,
      doc,
      seq: loaded.seq,
      conns: new Map(),
      queue: Promise.resolve(),
      lastUser: null,
      dirtySeq: 0,
    };
    // Two people opening the same document at once: the first to finish loading is the one kept.
    const raced = rooms.get(docId);
    if (raced) return raced;
    rooms.set(docId, room);
    return room;
  }

  /** Reads what other servers accepted after what this one has, applies it and shows it to the sockets here. */
  const catchUp = (room: Room) => inRoom(room, () => readNew(room));
  /** The work of `catchUp`, for a caller that is already in the document's queue. */
  async function readNew(room: Room) {
    for (const row of await docs!.since(room.docId, room.seq)) {
      Y.applyUpdate(room.doc, row.update);
      room.seq = row.seq;
      deliver(room, { t: "update", u: b64(row.update), from: "server" });
    }
  }

  function watch() {
    if (recheckTimer) return;
    recheckTimer = setInterval(() => void hub.recheck(), RECHECK_MS);
    recheckTimer.unref?.();
  }

  const hub = {
    id,
    /** What reads and keeps documents. Set once, when the server starts. */
    bind(service: Docs) {
      docs = service;
      // An edit the service makes itself (a bot wrote the file, a revision was put back) is shown to the people there like any other.
      service.onAppended((docId, seq, update) => {
        const room = rooms.get(docId);
        if (room) {
          void inRoom(room, async () => {
            // Another server's edit came in between and is not here yet: both are read, or the later number would hide it.
            if (seq > room.seq + 1) return readNew(room);
            Y.applyUpdate(room.doc, update);
            room.seq = Math.max(room.seq, seq);
            deliver(room, { t: "update", u: b64(update), from: "server" });
          });
        }
        relay({ k: "upd", docId, seq });
      });
    },
    link(next: DocLink | undefined) {
      link = next;
    },

    /** A socket opened a document. It is told the whole state to start from, then every edit that follows. */
    async join(conn: DocConn, workspaceId: string) {
      const room = await load(conn.docId, workspaceId);
      room.conns.set(conn.id, conn);
      watch();
      send(conn, {
        t: "hello",
        self: conn.id,
        role: conn.role,
        seq: room.seq,
        state: b64(Y.encodeStateAsUpdate(room.doc)),
      });
    },

    leave(conn: Pick<DocConn, "id" | "docId">) {
      const room = rooms.get(conn.docId);
      if (!room?.conns.delete(conn.id)) return;
      keepOrDrop(room);
    },

    /** An edit from a socket: kept, then shown to everyone else. A refusal is said to that socket only. */
    async edit(conn: DocConn, encoded: string) {
      const room = rooms.get(conn.docId);
      if (!room || !docs) return;
      if (conn.role !== "edit") return send(conn, { t: "error", code: "READ_ONLY" });
      if (!conn.limit("edit")) return send(conn, { t: "error", code: "RATE_LIMITED" });
      let update: Uint8Array;
      try {
        update = unb64(encoded);
      } catch {
        return send(conn, { t: "error", code: "INVALID" });
      }
      if (update.length === 0 || update.length > MAX_UPDATE_BYTES)
        return send(conn, { t: "error", code: "TOO_LARGE" });
      await inRoom(room, async () => {
        // A large edit is tried on a copy: if the text would pass its limit, nothing changes for anyone.
        if (update.length > CHECK_COPY_BYTES) {
          const copy = new Y.Doc();
          try {
            Y.applyUpdate(copy, Y.encodeStateAsUpdate(room.doc));
            Y.applyUpdate(copy, update);
            if (textBytes(copy) > MAX_DOC_BYTES)
              return send(conn, { t: "error", code: "TOO_LARGE" });
          } catch {
            return send(conn, { t: "error", code: "INVALID" });
          } finally {
            copy.destroy();
          }
        }
        try {
          Y.applyUpdate(room.doc, update);
        } catch {
          return send(conn, { t: "error", code: "INVALID" });
        }
        if (textBytes(room.doc) > MAX_DOC_BYTES) {
          // Past its limit by many small edits: the document is rebuilt from what was kept, and the sender starts again from it.
          const kept = await docs!.state(room.docId);
          room.doc.destroy();
          room.doc = new Y.Doc();
          if (kept.state.length) Y.applyUpdate(room.doc, kept.state);
          send(conn, { t: "error", code: "TOO_LARGE" });
          return send(conn, { t: "reload" });
        }
        const seq = await docs!.append(room.docId, conn.actor.userId, update);
        room.lastUser = conn.actor.userId;
        if (seq === room.seq + 1) {
          room.seq = seq;
          deliver(room, { t: "update", u: encoded, from: conn.id }, conn.id);
        } else {
          // Another server's edit was kept just before this one and is not here yet: taking the later number would hide it for good.
          await readNew(room).catch(() => deliver(room, { t: "reload" }));
        }
        relay({ k: "upd", docId: room.docId, seq });
        later(room);
      }).catch(() => send(conn, { t: "error", code: "INVALID" }));
    },

    /** Where a person is in the document: shown to the others as it comes, and kept nowhere. */
    aware(conn: DocConn, encoded: string) {
      const room = rooms.get(conn.docId);
      if (!room || encoded.length > MAX_AWARE_BYTES || !conn.limit("aware")) return;
      deliver(room, { t: "aware", a: encoded, from: conn.id }, conn.id);
      relay({ k: "aware", docId: room.docId, connId: conn.id, a: encoded });
    },

    /** What another server relayed. Its own messages come back through the same channel and are ignored. */
    receive(message: unknown) {
      const m = message as Partial<DocRelay> | null;
      if (!m || m.v !== 1 || m.from === id || typeof m.docId !== "string") return;
      const room = rooms.get(m.docId);
      if (!room) return;
      if (m.k === "upd" && typeof m.seq === "number" && m.seq > room.seq)
        void catchUp(room).catch(() => deliver(room, { t: "reload" }));
      else if (m.k === "aware" && typeof m.a === "string" && typeof m.connId === "string")
        deliver(room, { t: "aware", a: m.a, from: m.connId });
    },

    /**
     * Asks again whether each socket may still be here: a share was taken back, a document deleted or moved out of reach. A socket that
     * may no longer read is closed; one whose right to edit changed opens again with the right it has now.
     */
    async recheck() {
      if (!docs) return;
      for (const room of rooms.values()) {
        for (const conn of room.conns.values()) {
          let now: DocAccess | undefined;
          try {
            now = await tenant.run(room.workspaceId, () => docs!.access(conn.actor, room.docId));
          } catch (e) {
            if (!(e instanceof AccessError)) continue;
          }
          try {
            // Another check may have dealt with it while this one was asking.
            if (!room.conns.has(conn.id) || (now && now.role === conn.role)) continue;
            // Let go of it here too, so a second check does not close it again.
            room.conns.delete(conn.id);
            conn.socket.close(
              now ? DOC_CLOSE.reopen : DOC_CLOSE.noAccess,
              now ? "Reopen the document." : "No such document.",
            );
          } catch {
            /* already closed */
          }
        }
      }
    },

    /** Tells every open document to load again: relayed edits may have been lost (the link to the other servers was down). */
    reloadAll() {
      for (const room of rooms.values()) deliver(room, { t: "reload" });
    },

    /** The document's text now, while it is open here (tests read it). */
    textOf(docId: string) {
      return rooms.get(docId)?.doc.getText(DOC_TEXT).toString();
    },
    /** Writes the text of an open document to its file now. */
    snapshotAll: async (force = false) => {
      for (const room of rooms.values()) await snapshotNow(room, force);
    },
    openRooms: () => rooms.size,

    /** Stops the timers and lets every document go. */
    stop() {
      for (const room of rooms.values()) drop(room);
      if (recheckTimer) clearInterval(recheckTimer);
      recheckTimer = undefined;
    },
  };
  return hub;
}

/** A per-socket limit, so one tab cannot flood the others: edits and positions each get their own number of messages per second. */
export function createDocLimiter(
  limits: { edit: number; aware: number } = { edit: 20, aware: 30 },
  now: () => number = () => Date.now(),
) {
  let windowStart = now();
  const counts = { edit: 0, aware: 0 };
  return (kind: "edit" | "aware") => {
    const t = now();
    if (t - windowStart >= 1000) {
      windowStart = t;
      counts.edit = 0;
      counts.aware = 0;
    }
    return ++counts[kind] <= limits[kind];
  };
}

const holder = globalThis as { zettaDocHub?: DocHub };
/** One hub per process, like the canvas hub: a hot reload must not leave sockets on an old one. */
export const docHub: DocHub = (holder.zettaDocHub ??= createDocHub());

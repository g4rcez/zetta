import { CANVAS_CLOSE, type CanvasPresence, type CanvasServerMessage } from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import {
  createCanvasHub,
  createLimiter,
  MAX_RELAY_BYTES,
  type CanvasConn,
  type CanvasRelay,
} from "./live";

const tick = () => new Promise<void>((r) => setTimeout(r, 5));

function client(canvasId: string, userId: string, id = `${userId}-${canvasId}`) {
  const got: CanvasServerMessage[] = [];
  const closed: number[] = [];
  const conn: CanvasConn = {
    id,
    canvasId,
    userId,
    name: userId,
    role: "edit",
    socket: {
      send: (text) => void got.push(JSON.parse(text) as CanvasServerMessage),
      close: (code) => void closed.push(code),
    },
  };
  return { conn, got, closed };
}
const lastPresence = (got: CanvasServerMessage[]) =>
  [...got].reverse().find((m) => m.type === "presence") as
    | Extract<CanvasServerMessage, { type: "presence" }>
    | undefined;

describe("presence on a board", () => {
  test("whoever joins is listed for everyone there, and gone when they leave", async () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const a = client("c1", "ana");
    const b = client("c1", "bo");
    hub.join(a.conn);
    hub.join(b.conn);
    await tick();
    expect(
      lastPresence(a.got)!
        .people.map((p) => p.userId)
        .sort(),
    ).toEqual(["ana", "bo"]);
    hub.leave(b.conn);
    await tick();
    expect(lastPresence(a.got)!.people.map((p) => p.userId)).toEqual(["ana"]);
    hub.stop();
  });

  test("another board's people and messages never reach this one", async () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const a = client("c1", "ana");
    const other = client("c2", "bo");
    hub.join(a.conn);
    hub.join(other.conn);
    hub.broadcast("c1", { type: "reload" });
    await tick();
    expect(a.got.some((m) => m.type === "reload")).toBe(true);
    expect(other.got.some((m) => m.type === "reload")).toBe(false);
    expect(lastPresence(a.got)!.people.map((p) => p.userId)).toEqual(["ana"]);
    hub.stop();
  });

  test("a cursor and what someone selects or types in reach the others as presence", async () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const a = client("c1", "ana");
    const b = client("c1", "bo");
    hub.join(a.conn);
    hub.join(b.conn);
    hub.update(b.conn, { cursor: { x: 1, y: 2 }, selected: ["n1"], editing: "n1" });
    await tick();
    const seen = lastPresence(a.got)!.people.find((p) => p.userId === "bo")!;
    expect(seen).toMatchObject({ cursor: { x: 1, y: 2 }, selected: ["n1"], editing: "n1" });
    hub.stop();
  });

  test("a burst of cursor moves is sent as one presence message", async () => {
    const hub = createCanvasHub({ delayMs: 20 });
    const a = client("c1", "ana");
    hub.join(a.conn);
    await new Promise((r) => setTimeout(r, 40));
    const before = a.got.filter((m) => m.type === "presence").length;
    for (let i = 0; i < 25; i++) hub.update(a.conn, { cursor: { x: i, y: i } });
    await new Promise((r) => setTimeout(r, 60));
    expect(a.got.filter((m) => m.type === "presence").length - before).toBe(1);
    expect(lastPresence(a.got)!.people[0]!.cursor).toEqual({ x: 24, y: 24 });
    hub.stop();
  });
});

describe("changes between servers", () => {
  test("a change goes to the sockets here and over the link; a drag skips the socket that made it", () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const sent: CanvasRelay[] = [];
    hub.link({ send: (m) => void sent.push(m) });
    const a = client("c1", "ana");
    const b = client("c1", "bo");
    hub.join(a.conn);
    hub.join(b.conn);
    hub.broadcast("c1", { type: "drag", by: "ana", moves: [{ id: "n", x: 1, y: 2 }] }, a.conn.id);
    expect(a.got.some((m) => m.type === "drag")).toBe(false);
    expect(b.got.some((m) => m.type === "drag")).toBe(true);
    expect(sent.at(-1)).toMatchObject({ v: 1, from: hub.id, k: "msg", canvasId: "c1" });
    hub.stop();
  });

  test("a change too large for a NOTIFY goes to the other servers as a reload", () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const sent: CanvasRelay[] = [];
    hub.link({ send: (m) => void sent.push(m) });
    const a = client("c1", "ana");
    hub.join(a.conn);
    const big: CanvasServerMessage = {
      type: "change",
      seq: 3,
      by: "ana",
      change: {
        op: "node.put",
        node: {
          id: "n",
          kind: "note",
          refId: null,
          x: 0,
          y: 0,
          w: null,
          h: null,
          z: 0,
          parentId: null,
          data: { text: "x".repeat(MAX_RELAY_BYTES) },
          rev: 1,
        },
      },
    };
    hub.broadcast("c1", big);
    // Here the whole change arrives; the other servers are told to load the board again.
    expect(a.got.find((m) => m.type === "change")).toBeDefined();
    const relayed = sent.find((m) => m.k === "msg") as Extract<CanvasRelay, { k: "msg" }>;
    expect(relayed.msg).toEqual({ type: "reload" });
    hub.stop();
  });

  test("what another server relays reaches the sockets here, and a server's own messages are ignored", async () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const a = client("c1", "ana");
    hub.join(a.conn);
    hub.receive({ v: 1, from: hub.id, k: "msg", canvasId: "c1", msg: { type: "reload" } });
    expect(a.got.some((m) => m.type === "reload")).toBe(false);
    hub.receive({ v: 1, from: "elsewhere", k: "msg", canvasId: "c1", msg: { type: "reload" } });
    expect(a.got.some((m) => m.type === "reload")).toBe(true);
    // Garbage from the channel changes nothing.
    hub.receive(null);
    hub.receive({ v: 2, from: "x", k: "msg", canvasId: "c1" });
    hub.receive({ v: 1, from: "x", k: "msg" });
    hub.stop();
  });

  test("people on another server are listed, leave when they say so, and expire when their server goes quiet", async () => {
    let now = 1_000;
    const hub = createCanvasHub({ delayMs: 0, now: () => now });
    const a = client("c1", "ana");
    hub.join(a.conn);
    const remote: CanvasPresence = {
      connId: "r1",
      userId: "remote-rui",
      name: "Rui",
      color: "red",
      role: "view",
      cursor: null,
      selected: [],
      editing: null,
    };
    hub.receive({ v: 1, from: "other", k: "presence", canvasId: "c1", entry: remote });
    await tick();
    expect(
      lastPresence(a.got)!
        .people.map((p) => p.userId)
        .sort(),
    ).toEqual(["ana", "remote-rui"]);
    hub.receive({ v: 1, from: "other", k: "leave", canvasId: "c1", connId: "r1" });
    await tick();
    expect(lastPresence(a.got)!.people.map((p) => p.userId)).toEqual(["ana"]);
    // A server that crashed never says goodbye: its people drop out after a while.
    hub.receive({ v: 1, from: "other", k: "presence", canvasId: "c1", entry: remote });
    now += 31_000;
    hub.tick();
    await tick();
    expect(lastPresence(a.got)!.people.map((p) => p.userId)).toEqual(["ana"]);
    hub.stop();
  });
});

describe("access that changes while a board is open", () => {
  test("refresh sends the sockets of that board away to reopen, here and on the other servers", () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const sent: CanvasRelay[] = [];
    hub.link({ send: (m) => void sent.push(m) });
    const a = client("c1", "ana");
    const other = client("c2", "bo");
    hub.join(a.conn);
    hub.join(other.conn);
    hub.refresh("c1");
    expect(a.closed).toEqual([CANVAS_CLOSE.reopen]);
    expect(other.closed).toEqual([]);
    expect(sent.some((m) => m.k === "refresh" && m.canvasId === "c1")).toBe(true);
    hub.receive({ v: 1, from: "other", k: "refresh", canvasId: "c2" });
    expect(other.closed).toEqual([CANVAS_CLOSE.reopen]);
    hub.stop();
  });

  test("after the link to the other servers was down every open board is told to load again", () => {
    const hub = createCanvasHub({ delayMs: 0 });
    const a = client("c1", "ana");
    hub.join(a.conn);
    hub.reloadAll();
    expect(a.got.some((m) => m.type === "reload")).toBe(true);
    hub.stop();
  });
});

describe("one socket cannot flood a board", () => {
  test("cursors and drags have a limit per second, and so do saved changes, each apart", () => {
    let now = 0;
    const limit = createLimiter({ ephemeral: 3, saved: 2 }, () => now);
    expect([
      limit("ephemeral"),
      limit("ephemeral"),
      limit("ephemeral"),
      limit("ephemeral"),
    ]).toEqual([true, true, true, false]);
    expect([limit("saved"), limit("saved"), limit("saved")]).toEqual([true, true, false]);
    now += 1000;
    expect(limit("ephemeral")).toBe(true);
    expect(limit("saved")).toBe(true);
  });
});

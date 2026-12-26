import {
  canEdit,
  type CanvasClientMessage,
  type CanvasPresence,
  type CanvasRole,
  type CanvasServerMessage,
  type CanvasSnapshot,
} from "@zetta/core/canvas";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "../chat/chat-client";
import { canvasApi, liveUrl } from "./canvas-api";
import { createHistory, type History } from "./canvas-history";
import { createCanvasLive, type CanvasLive, type LiveStatus } from "./canvas-live";
import {
  applyChange,
  applyRemote,
  EMPTY_BOARD,
  fromSnapshot,
  isSaved,
  localChange,
  replay,
  type BoardState,
} from "./canvas-state";

/** Changes made while the socket is down wait here (at most this many) and go out when it is back. */
const PENDING_MAX = 200;
/** How long a drag by somebody else stays on screen without a new frame of it. */
const DRAG_FADE_MS = 1_500;

export type CanvasMeta = CanvasSnapshot["canvas"];
export type RemoteDrags = Readonly<Record<string, { x: number; y: number }>>;

/**
 * One open board: its rows, kept right by the socket, and what the person does to it. A change they make shows at once and is sent; the
 * server's answer (its own `seq` and revisions) replaces what was shown. Cursors and drags of others arrive as they happen and are never
 * kept. A missed change (a gap in `seq`, a reload message, a reconnect) loads the board again, and the person's own unsent changes are put
 * back on it.
 */
export function useCanvas(canvasId: string) {
  const [board, setBoard] = useState<BoardState>(EMPTY_BOARD);
  const [meta, setMeta] = useState<CanvasMeta | null>(null);
  const [role, setRole] = useState<CanvasRole>("none");
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [people, setPeople] = useState<CanvasPresence[]>([]);
  const [self, setSelf] = useState("");
  const [drags, setDrags] = useState<RemoteDrags>({});
  const [loaded, setLoaded] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [notice, setNotice] = useState<string>();
  // What an event handler reads is kept in refs: the socket outlives any one render.
  const boardRef = useRef(board);
  const roleRef = useRef<CanvasRole>("none");
  const pending = useRef<CanvasClientMessage[]>([]);
  const liveRef = useRef<CanvasLive | undefined>(undefined);
  const latestSeq = useRef(0);
  const loading = useRef(false);
  const again = useRef(false);
  const history = useRef<History>(createHistory());
  const [historyTick, setHistoryTick] = useState(0);
  /** The nodes selected in this tab, as last sent. */
  const selected = useRef<string[]>([]);

  const commit = useCallback((next: BoardState) => {
    boardRef.current = next;
    setBoard(next);
  }, []);

  const load = useCallback(async () => {
    // One load at a time; a request that comes in meanwhile makes one more after it.
    if (loading.current) {
      again.current = true;
      return;
    }
    loading.current = true;
    try {
      do {
        again.current = false;
        const snapshot = await canvasApi.snapshot(canvasId);
        commit(replay(fromSnapshot(snapshot), pending.current));
        setMeta(snapshot.canvas);
        setRole(snapshot.role);
        roleRef.current = snapshot.role;
        setLoaded(true);
        setFailure(undefined);
        // A change arrived while the board was being read, and the read does not hold it.
        if (latestSeq.current > snapshot.canvas.seq) again.current = true;
      } while (again.current);
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      loading.current = false;
    }
  }, [canvasId, commit]);

  useEffect(() => {
    let alive = true;
    let fade: ReturnType<typeof setTimeout> | undefined;
    boardRef.current = EMPTY_BOARD;
    pending.current = [];
    latestSeq.current = 0;
    history.current.clear();
    selected.current = [];
    setBoard(EMPTY_BOARD);
    setMeta(null);
    setRole("none");
    roleRef.current = "none";
    setLoaded(false);
    setFailure(undefined);
    setPeople([]);
    setDrags({});
    void load();

    const flush = () => {
      const waiting = pending.current;
      pending.current = [];
      for (const msg of waiting) if (!liveRef.current?.send(msg)) pending.current.push(msg);
    };
    const onMessage = (m: CanvasServerMessage) => {
      if (!alive) return;
      switch (m.type) {
        case "hello": {
          setSelf(m.self);
          // A new connection starts with nothing selected: the others are told what is selected here.
          if (selected.current.length)
            liveRef.current?.send({ type: "select", ids: selected.current });
          // Anything saved between the read and the socket opening, or a role that changed, is only in a new read.
          if (m.seq !== boardRef.current.seq || m.role !== roleRef.current) void load();
          flush();
          break;
        }
        case "change": {
          latestSeq.current = Math.max(latestSeq.current, m.seq);
          const next = applyRemote(boardRef.current, m.seq, m.change);
          if (next.gap) void load();
          else if (next.state !== boardRef.current) commit(next.state);
          if (m.change.op === "node.move") {
            const moved = new Set(m.change.moves.map((x) => x.id));
            setDrags((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !moved.has(id))));
          }
          break;
        }
        case "presence":
          setPeople(m.people);
          break;
        case "drag":
          setDrags((d) => ({
            ...d,
            ...Object.fromEntries(m.moves.map((x) => [x.id, { x: x.x, y: x.y }])),
          }));
          clearTimeout(fade);
          fade = setTimeout(() => setDrags({}), DRAG_FADE_MS);
          break;
        case "reload":
          void load();
          break;
        case "error":
          setNotice(m.message);
          // What the board showed for the change that was refused is not what the server holds.
          if (m.code !== "SLOW_DOWN") void load();
          break;
      }
    };
    const live = createCanvasLive({
      url: () => liveUrl(canvasId),
      onMessage,
      onStatus: (s) => alive && setStatus(s),
    });
    liveRef.current = live;
    return () => {
      alive = false;
      clearTimeout(fade);
      live.close();
      liveRef.current = undefined;
    };
  }, [canvasId, load, commit]);

  /**
   * Does something to the board: shows it now and sends it. Cursors, drags and selection are only sent; a change that is saved waits for
   * the socket when it is down. `track` puts it on the person's undo line.
   */
  const send = useCallback(
    (
      msg: CanvasClientMessage,
      options: { track?: boolean; group?: readonly CanvasClientMessage[] } = {},
    ) => {
      if (!isSaved(msg)) {
        if (msg.type === "select") selected.current = msg.ids;
        liveRef.current?.send(msg);
        return;
      }
      if (!canEdit(roleRef.current)) return;
      if (options.track) history.current.record(boardRef.current, options.group ?? [msg]);
      const change = localChange(boardRef.current, msg);
      if (change) commit(applyChange(boardRef.current, change));
      if (!liveRef.current?.send(msg))
        pending.current = [...pending.current, msg].slice(-PENDING_MAX);
      if (options.track) setHistoryTick((n) => n + 1);
    },
    [commit],
  );

  /** Several messages that are one action for undo: recorded together, sent in order. */
  const sendAll = useCallback(
    (msgs: readonly CanvasClientMessage[]) => {
      if (!canEdit(roleRef.current) || !msgs.length) return;
      history.current.record(boardRef.current, msgs);
      for (const msg of msgs) send(msg);
      setHistoryTick((n) => n + 1);
    },
    [send],
  );

  const step = useCallback(
    (direction: "undo" | "redo") => {
      const msgs =
        direction === "undo"
          ? history.current.undo(boardRef.current)
          : history.current.redo(boardRef.current);
      for (const msg of msgs) send(msg);
      setHistoryTick((n) => n + 1);
    },
    [send],
  );

  const others = useMemo(() => people.filter((p) => p.connId !== self), [people, self]);
  return {
    board,
    meta,
    role,
    status,
    /** Everyone with the board open but this tab. */
    others,
    self,
    drags,
    loaded,
    failure,
    notice,
    clearNotice: () => setNotice(undefined),
    editable: canEdit(role),
    send,
    sendAll,
    undo: () => step("undo"),
    redo: () => step("redo"),
    canUndo: history.current.canUndo(),
    canRedo: history.current.canRedo(),
    /** Changes only when the lines change, so a button follows them. */
    historyTick,
    reload: load,
  };
}
export type OpenCanvas = ReturnType<typeof useCanvas>;

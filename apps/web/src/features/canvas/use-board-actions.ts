import { useQueryClient } from "@tanstack/react-query";
import { useReactFlow } from "@xyflow/react";
import { uuidv7 } from "@zetta/core/uuid";
import {
  CANVAS_LIMITS,
  isRefKind,
  type CanvasClientMessage,
  type CanvasEdgeRow,
  type CanvasNodeRow,
} from "@zetta/core/canvas";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { useTranslation } from "@/i18n";
import { chatClient, errorMessage, type Bot } from "../chat/chat-client";
import { discussionsApi } from "../discussions/discussions-api";
import { canvasApi } from "./canvas-api";
import type { CanvasCommands } from "./canvas-context";
import { putOf } from "./canvas-history";
import {
  clearSpot,
  DEFAULT_SIZE,
  hasRoom,
  newNodeRow,
  spotFor,
  type BoardEdge,
  type BoardNode,
} from "./canvas-graph";
import type { PaletteDrop } from "./canvas-palette";
import type { OpenCanvas } from "./use-canvas";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
/** How far a pasted copy is moved from what it copies, so the two can be told apart. */
const PASTE_OFFSET = 36;

const edgeMessage = (source: string, target: string): CanvasClientMessage => ({
  type: "edge.put",
  edge: { id: uuidv7(), source, sourceHandle: null, target, targetHandle: null, kind: "link" },
});

/** Whether a key or a paste is for text being typed, not for the board. */
export function isTypingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el || !("tagName" in el)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/**
 * What a person does on an open board besides moving things: adding from the palette, dropping pictures, starting a chat, copying and
 * pasting, and the keys for undo. The pieces a node may call are collected in `commands`.
 */
export function useBoardActions(
  canvasId: string,
  canvas: OpenCanvas,
  wrapper: RefObject<HTMLDivElement | null>,
) {
  const { t } = useTranslation(["canvas"]);
  const rf = useReactFlow<BoardNode, BoardEdge>();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string>();
  // The handlers below are made once; they read the board as it is now through this ref.
  const latest = useRef(canvas);
  latest.current = canvas;
  const clipboard = useRef<{ nodes: CanvasNodeRow[]; edges: CanvasEdgeRow[] } | null>(null);

  const center = useCallback(() => {
    const box = wrapper.current?.getBoundingClientRect();
    return rf.screenToFlowPosition({
      x: box ? box.left + box.width / 2 : window.innerWidth / 2,
      y: box ? box.top + box.height / 2 : window.innerHeight / 2,
    });
  }, [rf, wrapper]);
  const room = useCallback(
    (extra = 1) => {
      const ok = hasRoom(Object.keys(latest.current.board.nodes).length + extra - 1);
      if (!ok) setMessage(t("board.full", { max: CANVAS_LIMITS.nodes }));
      return ok;
    },
    [t],
  );

  /** A new node of what the palette offers, with its top-left corner at `at`, or centred on the screen. */
  const addDrop = useCallback(
    (drop: PaletteDrop, at?: { x: number; y: number }) => {
      if (!room()) return;
      const rows = Object.values(latest.current.board.nodes);
      const spot = at ?? spotFor(drop.kind, center(), rows);
      const row = newNodeRow(drop.kind, spot, {
        refId: drop.refId ?? null,
        ...(drop.data ? { data: drop.data } : {}),
      });
      latest.current.send(putOf(row), { track: true });
    },
    [center, room],
  );

  const uploadImage = useCallback(
    (file: Blob, name: string) => canvasApi.uploadAsset(canvasId, file, name),
    [canvasId],
  );

  /** Pictures from the computer, one node each. */
  const addFiles = useCallback(
    async (files: readonly File[], at?: { x: number; y: number }) => {
      const pictures = files.filter((f) => IMAGE_TYPES.includes(f.type));
      if (pictures.length < files.length) setMessage(t("board.picturesOnly"));
      if (!pictures.length || !room(pictures.length)) return;
      const origin = at ?? center();
      for (const [i, file] of pictures.entries()) {
        try {
          const asset = await uploadImage(file, file.name || t("node.image"));
          const spot = spotFor(
            "image",
            { x: origin.x + i * 40, y: origin.y + i * 40 },
            Object.values(latest.current.board.nodes),
          );
          latest.current.send(
            putOf(newNodeRow("image", spot, { data: { assetId: asset.id, name: asset.name } })),
            { track: true },
          );
        } catch (e) {
          setMessage(errorMessage(e));
        }
      }
    },
    [center, room, t, uploadImage],
  );

  /** A new chat with `bot`, as a node: the conversation is made first, so the node points at something that exists. */
  const newChatWith = useCallback(
    async (bot: Pick<Bot, "id">, from?: CanvasNodeRow) => {
      if (!room(1)) return;
      try {
        const conversation = await chatClient.startConversation(bot.id);
        void queryClient.invalidateQueries({ queryKey: ["conversations"] });
        const rows = Object.values(latest.current.board.nodes);
        const spot = from
          ? { x: from.x + (from.w ?? 240) + 80, y: from.y }
          : spotFor("chat", center(), rows);
        const chat = newNodeRow("chat", spot, { refId: conversation.id, data: { botId: bot.id } });
        // The chat and its wire to the bot are one action: one undo takes both away.
        latest.current.sendAll(from ? [putOf(chat), edgeMessage(from.id, chat.id)] : [putOf(chat)]);
      } catch (e) {
        setMessage(errorMessage(e));
      }
    },
    [center, queryClient, room],
  );

  /**
   * A room with these bots in it, as a node to the right of them, wired from each. The room is made first, so the node points at something
   * that exists. One undo takes the node and its wires away (the room itself stays: it is in the Rooms page).
   */
  const startRoom = useCallback(
    async (bots: readonly CanvasNodeRow[], input: { title: string; goal: string }) => {
      if (!room(1)) return;
      const members = bots.flatMap((b) => (b.refId ? [{ bot: b.refId }] : []));
      const made = await discussionsApi.create({
        title: input.title,
        goal: input.goal,
        context: "",
        members,
      });
      void queryClient.invalidateQueries({ queryKey: ["discussions"] });
      const right = Math.max(...bots.map((b) => b.x + (b.w ?? 240)));
      const top = Math.min(...bots.map((b) => b.y));
      const node = newNodeRow(
        "room",
        clearSpot(
          Object.values(latest.current.board.nodes),
          { x: right + 120, y: top },
          DEFAULT_SIZE.room,
        ),
        { refId: made.id, data: { title: made.title } },
      );
      latest.current.sendAll([putOf(node), ...bots.map((b) => edgeMessage(b.id, node.id))]);
    },
    [queryClient, room],
  );

  const copySelection = useCallback(() => {
    const ids = new Set(
      rf
        .getNodes()
        .filter((n) => n.selected)
        .map((n) => n.id),
    );
    if (!ids.size) return false;
    const { nodes, edges } = latest.current.board;
    clipboard.current = {
      nodes: [...ids].flatMap((id) => (nodes[id] ? [nodes[id]!] : [])),
      edges: Object.values(edges).filter((e) => ids.has(e.source) && ids.has(e.target)),
    };
    return true;
  }, [rf]);

  /** Puts what was copied back, moved a little and with new ids; the wires between the copies come too. */
  const pasteCopied = useCallback(() => {
    const copied = clipboard.current;
    if (!copied?.nodes.length || !room(copied.nodes.length)) return false;
    const ids = new Map(copied.nodes.map((n) => [n.id, uuidv7()]));
    const nodes = copied.nodes.map((n): CanvasNodeRow => ({
      ...n,
      id: ids.get(n.id)!,
      x: n.x + PASTE_OFFSET,
      y: n.y + PASTE_OFFSET,
      parentId: n.parentId ? (ids.get(n.parentId) ?? null) : null,
      rev: 1,
    }));
    const edges = copied.edges.map((e): CanvasEdgeRow => ({
      ...e,
      id: uuidv7(),
      source: ids.get(e.source)!,
      target: ids.get(e.target)!,
    }));
    // A frame first, so what sits in it can name it.
    const ordered = [...nodes].sort(
      (a, b) => Number(b.kind === "frame") - Number(a.kind === "frame"),
    );
    latest.current.sendAll([
      ...ordered.map(putOf),
      ...edges.map((edge): CanvasClientMessage => ({ type: "edge.put", edge })),
    ]);
    // The next paste copies the copies, so it lands further on again.
    clipboard.current = { nodes, edges };
    return true;
  }, [room]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target) || !latest.current.editable) return;
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.some((f) => f.type.startsWith("image/"))) {
        e.preventDefault();
        void addFiles(files);
      } else if (pasteCopied()) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) latest.current.redo();
        else latest.current.undo();
      } else if (key === "y") {
        e.preventDefault();
        latest.current.redo();
      } else if (key === "c" && copySelection()) e.preventDefault();
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("keydown", onKey);
    };
  }, [addFiles, copySelection, pasteCopied]);

  const commands = useMemo<CanvasCommands>(
    () => ({
      canvasId,
      editable: canvas.editable,
      viewerId: canvas.self,
      setData(id, data) {
        const row = latest.current.board.nodes[id];
        if (row) latest.current.send(putOf({ ...row, data }), { track: true });
      },
      resize(id, rect) {
        const row = latest.current.board.nodes[id];
        if (row)
          latest.current.send(putOf({ ...row, x: rect.x, y: rect.y, w: rect.w, h: rect.h }), {
            track: true,
          });
      },
      remove(ids) {
        latest.current.send({ type: "node.remove", ids }, { track: true });
      },
      add(row, from) {
        if (!room()) return;
        latest.current.sendAll(from ? [putOf(row), edgeMessage(from, row.id)] : [putOf(row)]);
      },
      editing(nodeId) {
        latest.current.send({ type: "editing", nodeId });
      },
      uploadImage,
      async startChat(botNodeId) {
        const bot = latest.current.board.nodes[botNodeId];
        if (!bot || !isRefKind(bot.kind) || !bot.refId) return;
        await newChatWith({ id: bot.refId }, bot);
      },
    }),
    [canvasId, canvas.editable, canvas.self, newChatWith, room, uploadImage],
  );

  return {
    commands,
    addDrop,
    addFiles,
    newChatWith,
    startRoom,
    center,
    message,
    clearMessage: () => setMessage(undefined),
  };
}

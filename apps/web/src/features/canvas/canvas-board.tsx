import {
  ArrowLeftIcon,
  ArrowUUpLeftIcon,
  ArrowUUpRightIcon,
  ShareNetworkIcon,
  PulseIcon,
  SidebarSimpleIcon,
  WifiSlashIcon,
} from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { uuidv7 } from "@zetta/core/uuid";
import {
  CANVAS_LIMITS,
  canEdit,
  canManage,
  type CanvasClientMessage,
  type CanvasPresence,
} from "@zetta/core/canvas";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { ActionHint } from "@/components/action-hint";
import { BotsContext } from "@/components/bot-identity";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { botQueries } from "../chat/use-bots";
import { flowLabels } from "../org/flow-labels";
import { Loading } from "../shared/ui";
import { canvasApi } from "./canvas-api";
import { CanvasEdge } from "./canvas-edge";
import { BoardContext, CanvasCommandsContext, TypingContext, type Typing } from "./canvas-context";
import {
  frameAt,
  MAX_ZOOM,
  MIN_ZOOM,
  canConnect,
  toFlowEdges,
  toFlowNodes,
  type BoardEdge,
  type BoardNode,
} from "./canvas-graph";
import { putOf } from "./canvas-history";
import { CanvasPalette, readDrop, PALETTE_MIME } from "./canvas-palette";
import { CanvasShare } from "./canvas-share";
import { nodeTypes } from "./nodes";
import { ActivityPanel } from "./canvas-activity";
import { wireAction, type WireAction } from "./canvas-actions";
import { WireActionDialog } from "./wire-action";
import { PresenceBar, RemoteCursors } from "./presence";
import { StartRoom } from "./start-room";
import { useBoardActions } from "./use-board-actions";
import { useCanvas, type OpenCanvas } from "./use-canvas";
import { useQueries } from "@tanstack/react-query";
import { errorMessage } from "../chat/chat-client";

const edgeTypes = { canvas: CanvasEdge };
/** How often the position of a node being dragged, and the cursor, are sent. */
const SEND_EVERY_MS = 50;
const NO_NODES: BoardNode[] = [];

/** The title of the canvas. Its owner renames it in place; the others read it. */
function TitleField({ canvas }: { canvas: OpenCanvas }) {
  const { t } = useTranslation(["canvas"]);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const meta = canvas.meta;
  if (!meta) return null;
  async function finish() {
    const next = (draft ?? "").trim();
    setDraft(null);
    if (!next || next === meta!.title) return;
    try {
      await canvasApi.rename(meta!.id, next, meta!.version);
      await canvas.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <div className="flex min-w-0 flex-col">
      {canManage(canvas.role) ? (
        <input
          className="min-w-0 rounded bg-transparent px-1 text-sm font-semibold outline-none hover:bg-muted focus:bg-muted"
          value={draft ?? meta.title}
          maxLength={CANVAS_LIMITS.titleChars}
          aria-label={t("toolbar.title")}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void finish()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setDraft(null);
          }}
        />
      ) : (
        <h1 className="truncate px-1 text-sm font-semibold">{meta.title}</h1>
      )}
      {error ? (
        <p role="alert" className="px-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Toolbar({
  canvas,
  paletteOpen,
  activityOpen,
  onActivity,
  onPalette,
  onShare,
}: {
  canvas: OpenCanvas;
  paletteOpen: boolean;
  activityOpen: boolean;
  onActivity: () => void;
  onPalette: () => void;
  onShare: () => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const offline = canvas.status === "reconnecting" || canvas.status === "connecting";
  return (
    <header className="flex shrink-0 items-center gap-2 border-b bg-background px-2 py-1.5">
      <ActionHint label={t("toolbar.back")} side="bottom">
        <Link
          to="/canvas"
          aria-label={t("toolbar.back")}
          className="grid size-8 place-items-center rounded-md hover:bg-muted"
        >
          <ArrowLeftIcon size={18} aria-hidden={true} />
        </Link>
      </ActionHint>
      <ActionHint
        label={paletteOpen ? t("toolbar.hidePalette") : t("toolbar.showPalette")}
        side="bottom"
      >
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={paletteOpen ? t("toolbar.hidePalette") : t("toolbar.showPalette")}
          aria-pressed={paletteOpen}
          onClick={onPalette}
        >
          <SidebarSimpleIcon size={18} aria-hidden={true} />
        </Button>
      </ActionHint>
      <TitleField canvas={canvas} />
      {offline ? (
        <span
          role="status"
          className="flex items-center gap-1 rounded-full bg-warn/15 px-2 py-0.5 text-xs text-warn"
        >
          <WifiSlashIcon size={13} aria-hidden={true} />
          {canvas.status === "connecting" ? t("toolbar.connecting") : t("toolbar.reconnecting")}
        </span>
      ) : null}
      {!canEdit(canvas.role) ? (
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {t("toolbar.viewOnly")}
        </span>
      ) : null}
      <div className="ml-auto flex items-center gap-2">
        <PresenceBar others={canvas.others} />
        <ActionHint label={t("toolbar.activity")} side="bottom">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={t("toolbar.activity")}
            aria-pressed={activityOpen}
            onClick={onActivity}
          >
            <PulseIcon size={18} aria-hidden={true} />
          </Button>
        </ActionHint>
        {canEdit(canvas.role) ? (
          <>
            <ActionHint label={t("toolbar.undo")} side="bottom">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("toolbar.undo")}
                disabled={!canvas.canUndo}
                onClick={canvas.undo}
              >
                <ArrowUUpLeftIcon size={18} aria-hidden={true} />
              </Button>
            </ActionHint>
            <ActionHint label={t("toolbar.redo")} side="bottom">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("toolbar.redo")}
                disabled={!canvas.canRedo}
                onClick={canvas.redo}
              >
                <ArrowUUpRightIcon size={18} aria-hidden={true} />
              </Button>
            </ActionHint>
          </>
        ) : null}
        {canManage(canvas.role) ? (
          <Button type="button" size="sm" variant="outline" onClick={onShare}>
            <ShareNetworkIcon size={16} aria-hidden={true} />
            {t("toolbar.share")}
          </Button>
        ) : null}
      </div>
    </header>
  );
}

/** The ReactFlow board and everything on it. Positions and sizes live in the rows; what React Flow alone knows (selection) stays here. */
function Board({ canvasId, canvas }: { canvasId: string; canvas: OpenCanvas }) {
  const { t } = useTranslation(["canvas"]);
  const { resolvedTheme } = useTheme();
  const rf = useReactFlow<BoardNode, BoardEdge>();
  const wrapper = useRef<HTMLDivElement>(null);
  const [nodes, setNodes] = useNodesState<BoardNode>(NO_NODES);
  const [edges, setEdges] = useEdgesState<BoardEdge>([]);
  const [paletteOpen, setPaletteOpen] = useState(true);
  const [shareOpen, setShareOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  // A wire that can do something, waiting for the person to choose: do it too, or only draw the line.
  const [asking, setAsking] = useState<{ connection: Connection; action: WireAction }>();
  // The bots that are selected, for the action that turns them into a room.
  const [pickedBots, setPickedBots] = useState<readonly string[]>([]);
  const actions = useBoardActions(canvasId, canvas, wrapper);
  const dragging = useRef(new Set<string>());
  const frameDrag = useRef<{
    frame: string;
    origin: { x: number; y: number };
    kids: Map<string, { x: number; y: number }>;
  } | null>(null);
  const lastDragSent = useRef(0);
  // The last frame of a drag that the pause between sends held back: it goes out when the pause ends, so others see where it stopped.
  const trailingDrag = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastCursorSent = useRef(0);
  const { board } = canvas;
  const rows = useMemo(() => Object.values(board.nodes), [board.nodes]);

  // The rows are the truth; React Flow gets them with the selection and measures it already holds.
  useEffect(() => {
    setNodes((prev) => toFlowNodes(rows, prev, dragging.current));
  }, [rows, setNodes]);
  useEffect(() => {
    setEdges((prev) => {
      const picked = new Set(prev.filter((e) => e.selected).map((e) => e.id));
      return toFlowEdges(Object.values(board.edges)).map((e) =>
        picked.has(e.id) ? { ...e, selected: true } : e,
      );
    });
  }, [board.edges, setEdges]);
  // Somebody else is dragging a node: it moves on this screen too, though nothing is saved until they drop it.
  useEffect(() => {
    if (!Object.keys(canvas.drags).length) return;
    setNodes((prev) =>
      prev.map((n) =>
        canvas.drags[n.id] && !dragging.current.has(n.id)
          ? { ...n, position: canvas.drags[n.id]! }
          : n,
      ),
    );
  }, [canvas.drags, setNodes]);

  // The bots the nodes name, read together so each bot node and chat can draw its face.
  const botIds = useMemo(
    () => [
      ...new Set(
        rows.flatMap((n) =>
          n.kind === "bot" && n.refId
            ? [n.refId]
            : typeof n.data.botId === "string"
              ? [n.data.botId]
              : [],
        ),
      ),
    ],
    [rows],
  );
  const botReads = useQueries({ queries: botIds.map((id) => botQueries.one(id)) });
  const bots = useMemo(
    () => new Map(botReads.flatMap((r) => (r.data ? [[r.data.id, r.data] as const] : []))),
    [botReads],
  );
  const typing = useMemo(
    () =>
      Object.fromEntries(
        canvas.others.flatMap((p: CanvasPresence) =>
          p.editing
            ? [[p.editing, { name: p.name, color: p.color } satisfies Typing] as const]
            : [],
        ),
      ),
    [canvas.others],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<BoardNode>[]) => {
      setNodes((prev) => applyNodeChanges(changes, prev));
      const gone = changes.flatMap((c) => (c.type === "remove" ? [c.id] : []));
      if (gone.length) canvas.send({ type: "node.remove", ids: gone }, { track: true });
    },
    [canvas, setNodes],
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange<BoardEdge>[]) => {
      setEdges((prev) => applyEdgeChanges(changes, prev));
      const gone = changes.flatMap((c) => (c.type === "remove" ? [c.id] : []));
      if (gone.length) canvas.send({ type: "edge.remove", ids: gone }, { track: true });
    },
    [canvas, setEdges],
  );
  const drawWire = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target) return;
      canvas.send(
        {
          type: "edge.put",
          edge: {
            id: uuidv7(),
            source: c.source,
            sourceHandle: c.sourceHandle ?? null,
            target: c.target,
            targetHandle: c.targetHandle ?? null,
            kind: "link",
          },
        },
        { track: true },
      );
    },
    [canvas],
  );
  const onConnect = useCallback(
    (c: Connection) => {
      const from = c.source ? board.nodes[c.source] : undefined;
      const to = c.target ? board.nodes[c.target] : undefined;
      const action = from && to ? wireAction(from, to) : null;
      if (action) setAsking({ connection: c, action });
      else drawWire(c);
    },
    [board.nodes, drawWire],
  );
  const isValidConnection = useCallback(
    (c: { source: string; target: string }) => {
      const from = board.nodes[c.source];
      const to = board.nodes[c.target];
      return !!from && !!to && from.id !== to.id && canConnect(from.kind, to.kind);
    },
    [board.nodes],
  );

  // A frame takes what is in it along when it is dragged.
  const onNodeDragStart = useCallback(
    (_: unknown, node: BoardNode, all: BoardNode[]) => {
      for (const n of all) dragging.current.add(n.id);
      if (node.type === "frame") {
        const kids = rows.filter((r) => r.parentId === node.id);
        for (const k of kids) dragging.current.add(k.id);
        frameDrag.current = {
          frame: node.id,
          origin: { ...node.position },
          kids: new Map(kids.map((k) => [k.id, { x: k.x, y: k.y }])),
        };
      }
    },
    [rows],
  );
  const onNodeDrag = useCallback(
    (_: unknown, node: BoardNode, all: BoardNode[]) => {
      const drag = frameDrag.current;
      let moves = all.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y }));
      if (drag && node.id === drag.frame) {
        const dx = node.position.x - drag.origin.x;
        const dy = node.position.y - drag.origin.y;
        const kids = [...drag.kids].map(([id, p]) => ({ id, x: p.x + dx, y: p.y + dy }));
        setNodes((prev) =>
          prev.map((n) =>
            drag.kids.has(n.id)
              ? {
                  ...n,
                  position: { x: drag.kids.get(n.id)!.x + dx, y: drag.kids.get(n.id)!.y + dy },
                }
              : n,
          ),
        );
        moves = [...moves, ...kids];
      }
      const send = () => {
        trailingDrag.current = undefined;
        lastDragSent.current = Date.now();
        canvas.send({ type: "node.move", moves, final: false });
      };
      const wait = SEND_EVERY_MS - (Date.now() - lastDragSent.current);
      clearTimeout(trailingDrag.current);
      if (wait <= 0) send();
      else trailingDrag.current = setTimeout(send, wait);
    },
    [canvas, setNodes],
  );
  const onNodeDragStop = useCallback(
    (_: unknown, node: BoardNode, all: BoardNode[]) => {
      const drag = frameDrag.current;
      const frames = rows.filter((r) => r.kind === "frame");
      const moved = new Map(
        all.map((n) => [
          n.id,
          { x: n.position.x, y: n.position.y, w: n.measured?.width, h: n.measured?.height },
        ]),
      );
      if (drag && node.id === drag.frame) {
        const dx = node.position.x - drag.origin.x;
        const dy = node.position.y - drag.origin.y;
        for (const [id, p] of drag.kids)
          moved.set(id, { x: p.x + dx, y: p.y + dy, w: undefined, h: undefined });
      }
      const msgs: CanvasClientMessage[] = [];
      const moves: { id: string; x: number; y: number }[] = [];
      for (const [id, p] of moved) {
        const row = board.nodes[id];
        if (!row) continue;
        if (Math.abs(row.x - p.x) < 0.5 && Math.abs(row.y - p.y) < 0.5) continue;
        const kidOfDraggedFrame = drag?.kids.has(id) ?? false;
        // A node dropped inside a frame belongs to it, and one dragged out of it does not; a frame's kids stay where they are in it.
        const parentId =
          row.kind === "frame" || kidOfDraggedFrame
            ? row.parentId
            : frameAt({ id, x: p.x, y: p.y, w: p.w ?? row.w, h: p.h ?? row.h }, frames);
        if (parentId !== row.parentId) msgs.push(putOf({ ...row, x: p.x, y: p.y, parentId }));
        else moves.push({ id, x: p.x, y: p.y });
      }
      if (moves.length) msgs.push({ type: "node.move", moves, final: true });
      clearTimeout(trailingDrag.current);
      trailingDrag.current = undefined;
      dragging.current.clear();
      frameDrag.current = null;
      if (msgs.length) canvas.sendAll(msgs);
    },
    [board.nodes, canvas, rows],
  );

  const sendCursor = useCallback(
    (e: ReactPointerEvent) => {
      const now = Date.now();
      if (now - lastCursorSent.current < SEND_EVERY_MS) return;
      lastCursorSent.current = now;
      const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      canvas.send({ type: "cursor", x: at.x, y: at.y });
    },
    [canvas, rf],
  );
  const onDrop = useCallback(
    (e: ReactDragEvent) => {
      if (!canvas.editable) return;
      e.preventDefault();
      const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const drop = readDrop(e);
      if (drop) return actions.addDrop(drop, at);
      void actions.addFiles([...e.dataTransfer.files], at);
    },
    [actions, canvas.editable, rf],
  );

  return (
    <CanvasCommandsContext.Provider value={actions.commands}>
      <BoardContext.Provider value={board}>
        <TypingContext.Provider value={typing}>
          <BotsContext.Provider value={bots}>
            <div className="flex h-full min-h-0 flex-col">
              <Toolbar
                canvas={canvas}
                paletteOpen={paletteOpen}
                activityOpen={activityOpen}
                onActivity={() => setActivityOpen((o) => !o)}
                onPalette={() => setPaletteOpen((o) => !o)}
                onShare={() => setShareOpen(true)}
              />
              {actions.message || canvas.notice ? (
                <p
                  role="alert"
                  className="flex items-center gap-2 border-b bg-warn/10 px-3 py-1.5 text-xs"
                >
                  <span className="flex-1">{actions.message ?? canvas.notice}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      actions.message ? actions.clearMessage() : canvas.clearNotice()
                    }
                  >
                    {t("board.dismiss")}
                  </Button>
                </p>
              ) : null}
              <div className="flex min-h-0 flex-1">
                {paletteOpen ? (
                  <CanvasPalette
                    editable={canvas.editable}
                    onAdd={(drop) => actions.addDrop(drop)}
                    onUpload={(files) => void actions.addFiles(files)}
                    onNewChat={(bot) => void actions.newChatWith(bot)}
                  />
                ) : null}
                <div
                  ref={wrapper}
                  className="relative min-w-0 flex-1"
                  onPointerMove={sendCursor}
                  onDragOver={(e) => {
                    if (
                      canvas.editable &&
                      (e.dataTransfer.types.includes(PALETTE_MIME) ||
                        e.dataTransfer.types.includes("Files"))
                    ) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "copy";
                    }
                  }}
                  onDrop={onDrop}
                >
                  <ReactFlow<BoardNode, BoardEdge>
                    colorMode={resolvedTheme === "light" ? "light" : "dark"}
                    ariaLabelConfig={flowLabels()}
                    nodes={nodes}
                    edges={edges}
                    nodeTypes={nodeTypes}
                    edgeTypes={edgeTypes}
                    onNodesChange={onNodesChange}
                    onEdgesChange={onEdgesChange}
                    onConnect={onConnect}
                    isValidConnection={isValidConnection}
                    onNodeDragStart={onNodeDragStart}
                    onNodeDrag={onNodeDrag}
                    onNodeDragStop={onNodeDragStop}
                    onSelectionChange={({ nodes: picked }) => {
                      canvas.send({ type: "select", ids: picked.map((n) => n.id) });
                      const bots = picked.filter((n) => n.type === "bot").map((n) => n.id);
                      setPickedBots((was) =>
                        was.length === bots.length && was.every((b, i) => b === bots[i])
                          ? was
                          : bots,
                      );
                    }}
                    nodesDraggable={canvas.editable}
                    nodesConnectable={canvas.editable}
                    edgesReconnectable={false}
                    deleteKeyCode={canvas.editable ? ["Backspace", "Delete"] : null}
                    minZoom={MIN_ZOOM}
                    maxZoom={MAX_ZOOM}
                    onlyRenderVisibleElements
                    // The rows carry the stacking order (a frame sits behind what is in it): a selected node is not lifted over the rest.
                    elevateNodesOnSelect={false}
                    fitView
                    // Space with the mouse pans, as in a drawing tool; the wheel zooms, and two fingers on a trackpad pan.
                    panOnScroll
                    selectionOnDrag
                    panOnDrag={[1, 2]}
                    zoomActivationKeyCode={["Meta", "Control"]}
                    panActivationKeyCode="Space"
                    proOptions={{ hideAttribution: true }}
                  >
                    <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} />
                    <Controls showInteractive={false} />
                    <MiniMap pannable zoomable className="!bg-card" />
                    <RemoteCursors others={canvas.others} />
                  </ReactFlow>
                  {canvas.editable ? (
                    <StartRoom
                      bots={pickedBots.flatMap((id) => (board.nodes[id] ? [board.nodes[id]!] : []))}
                      onStart={actions.startRoom}
                    />
                  ) : null}
                </div>
                {activityOpen ? <ActivityPanel nodes={Object.values(board.nodes)} /> : null}
              </div>
            </div>
            {asking ? (
              <WireActionDialog
                action={asking.action}
                onDraw={() => drawWire(asking.connection)}
                onClose={() => setAsking(undefined)}
              />
            ) : null}
            {shareOpen ? (
              <CanvasShare canvasId={canvasId} onClose={() => setShareOpen(false)} />
            ) : null}
          </BotsContext.Provider>
        </TypingContext.Provider>
      </BoardContext.Provider>
    </CanvasCommandsContext.Provider>
  );
}

/** A canvas, open: it loads, connects, and shows the board. A person with no access, or a canvas that is gone, is told so. */
export function CanvasBoardPage({ canvasId }: { canvasId: string }) {
  const { t } = useTranslation(["canvas"]);
  const canvas = useCanvas(canvasId);
  if (canvas.status === "denied" || (canvas.failure && !canvas.loaded)) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div className="space-y-3">
          <p className="text-sm">{canvas.failure ?? t("board.noAccess")}</p>
          <Link to="/canvas" className="text-sm text-primary hover:underline">
            {t("toolbar.back")}
          </Link>
        </div>
      </div>
    );
  }
  if (!canvas.loaded) return <Loading />;
  return (
    <ReactFlowProvider>
      <Board canvasId={canvasId} canvas={canvas} />
    </ReactFlowProvider>
  );
}

import {
  BooksIcon,
  ChatCircleTextIcon,
  ClockCountdownIcon,
  FlowArrowIcon,
  FrameCornersIcon,
  HashIcon,
  ImageSquareIcon,
  NotePencilIcon,
  PackageIcon,
  PencilSimpleLineIcon,
  PlugsConnectedIcon,
  RobotIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { CanvasNodeKind } from "@zetta/core/canvas";
import { cn } from "@zetta/ui/lib/utils";
import {
  useDeferredValue,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type DragEvent,
  type ReactNode,
} from "react";

import { Button, Input } from "@/components/ui";
import { LoadMore } from "@/components/load-more";
import { TabList, tabId } from "@/components/tab-list";
import { flatItems, pageInfiniteOptions } from "@/lib/page";
import { useTranslation } from "@/i18n";
import { artifactsQueries } from "../artifacts/artifacts-api";
import type { Bot, Conversation } from "../chat/chat-client";
import { chatQueries } from "../chat/chat-queries";
import { botQueries } from "../chat/use-bots";
import { discussionsQueries } from "../discussions/discussions-api";
import { memoryQueries, type ListRow } from "../memory/memory-api";
import { pluginsQueries } from "../plugins/plugins-api";
import { routinesQueries } from "../routines/routines-api";

/** What a person drags from the palette onto the board, or clicks to add: a new node of this kind, pointing at this thing. */
export type PaletteDrop = {
  kind: CanvasNodeKind;
  refId?: string | null;
  data?: Record<string, unknown>;
};
export const PALETTE_MIME = "application/x-zetta-canvas";
export const readDrop = (e: DragEvent): PaletteDrop | null => {
  try {
    const raw = e.dataTransfer.getData(PALETTE_MIME);
    return raw ? (JSON.parse(raw) as PaletteDrop) : null;
  } catch {
    return null;
  }
};

const TABS = [
  "add",
  "bots",
  "chats",
  "rooms",
  "workflows",
  "routines",
  "plugins",
  "memory",
  "artifacts",
] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = {
  add: "palette.tab.add",
  bots: "palette.tab.bots",
  chats: "palette.tab.chats",
  rooms: "palette.tab.rooms",
  workflows: "palette.tab.workflows",
  routines: "palette.tab.routines",
  plugins: "palette.tab.plugins",
  memory: "palette.tab.memory",
  artifacts: "palette.tab.artifacts",
} as const satisfies Record<Tab, string>;
const PAGE_SIZE = 30;

type Icon = ComponentType<{ size?: number; "aria-hidden"?: boolean }>;

/** One thing that can be added: a row to click, or to drag onto the board. */
function PaletteRow({
  drop,
  icon: IconComponent,
  title,
  sub,
  editable,
  onAdd,
  children,
}: {
  drop: PaletteDrop;
  icon: Icon;
  title: string;
  sub?: string | undefined;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
  children?: ReactNode;
}) {
  return (
    <li
      draggable={editable}
      onDragStart={(e) => {
        e.dataTransfer.setData(PALETTE_MIME, JSON.stringify(drop));
        e.dataTransfer.effectAllowed = "copy";
      }}
      className="flex min-w-0 items-center gap-1.5 rounded-md border bg-card px-2 py-1.5 text-sm"
    >
      <IconComponent size={16} aria-hidden={true} />
      <button
        type="button"
        disabled={!editable}
        onClick={() => onAdd(drop)}
        className="min-w-0 flex-1 text-left disabled:opacity-60"
      >
        <span className="block truncate">{title}</span>
        {sub ? <span className="block truncate text-xs text-muted-foreground">{sub}</span> : null}
      </button>
      {children}
    </li>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-1 py-2 text-xs text-muted-foreground">{text}</p>;
}

function AddTab({
  editable,
  onAdd,
  onUpload,
}: {
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
  onUpload: (files: File[]) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const file = useRef<HTMLInputElement>(null);
  const kinds = [
    { kind: "note", icon: NotePencilIcon, label: t("node.note") },
    { kind: "sketch", icon: PencilSimpleLineIcon, label: t("node.sketch") },
    { kind: "frame", icon: FrameCornersIcon, label: t("node.frame") },
  ] as const;
  return (
    <ul className="space-y-1.5">
      {kinds.map((k) => (
        <PaletteRow
          key={k.kind}
          drop={{ kind: k.kind }}
          icon={k.icon}
          title={k.label}
          editable={editable}
          onAdd={onAdd}
        />
      ))}
      <li className="flex items-center gap-1.5 rounded-md border bg-card px-2 py-1.5 text-sm">
        <ImageSquareIcon size={16} aria-hidden={true} />
        <button
          type="button"
          disabled={!editable}
          className="min-w-0 flex-1 text-left disabled:opacity-60"
          onClick={() => file.current?.click()}
        >
          <span className="flex items-center gap-1.5">
            {t("palette.picture")}
            <UploadSimpleIcon size={13} aria-hidden={true} />
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {t("palette.pictureHint")}
          </span>
        </button>
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          className="sr-only"
          aria-label={t("palette.picture")}
          onChange={(e) => {
            onUpload([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </li>
    </ul>
  );
}

function BotsTab({
  q,
  editable,
  onAdd,
  onNewChat,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
  onNewChat: (bot: Bot) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const query = useInfiniteQuery(botQueries.list(q ? { q, search: "card" } : {}));
  const bots = flatItems(query.data);
  return (
    <>
      <ul className="space-y-1.5">
        {bots.map((bot) => (
          <PaletteRow
            key={bot.id}
            drop={{ kind: "bot", refId: bot.id, data: { name: bot.name } }}
            icon={RobotIcon}
            title={bot.name}
            sub={bot.role || undefined}
            editable={editable}
            onAdd={onAdd}
          >
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!editable}
              onClick={() => onNewChat(bot)}
            >
              {t("palette.newChat")}
            </Button>
          </PaletteRow>
        ))}
      </ul>
      {query.isSuccess && !bots.length ? <Empty text={t("palette.empty")} /> : null}
      <LoadMore
        hasMore={!!query.hasNextPage}
        loading={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
      />
    </>
  );
}

function ChatsTab({
  q,
  editable,
  onAdd,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const query = useInfiniteQuery(chatQueries.conversations({ q: q || undefined, sort: "recent" }));
  const chats: Conversation[] = flatItems(query.data);
  return (
    <>
      <ul className="space-y-1.5">
        {chats.map((c) => (
          <PaletteRow
            key={c.id}
            drop={{ kind: "chat", refId: c.id, data: { botId: c.botId } }}
            icon={ChatCircleTextIcon}
            title={c.title || t("node.chat")}
            sub={c.preview?.text}
            editable={editable}
            onAdd={onAdd}
          />
        ))}
      </ul>
      {query.isSuccess && !chats.length ? <Empty text={t("palette.empty")} /> : null}
      <LoadMore
        hasMore={!!query.hasNextPage}
        loading={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
      />
    </>
  );
}

function RoomsTab({
  q,
  editable,
  onAdd,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const query = useInfiniteQuery(discussionsQueries.list({ state: "active", ...(q ? { q } : {}) }));
  const rooms = flatItems(query.data);
  return (
    <>
      <ul className="space-y-1.5">
        {rooms.map((r) => (
          <PaletteRow
            key={r.id}
            drop={{ kind: "room", refId: r.id, data: { title: r.title } }}
            icon={HashIcon}
            title={r.title}
            sub={r.goal || undefined}
            editable={editable}
            onAdd={onAdd}
          />
        ))}
      </ul>
      {query.isSuccess && !rooms.length ? <Empty text={t("palette.empty")} /> : null}
      <LoadMore
        hasMore={!!query.hasNextPage}
        loading={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
      />
    </>
  );
}

type FlowRow = { id: string; name: string };
function WorkflowsTab({
  q,
  editable,
  onAdd,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const query = useInfiniteQuery(
    pageInfiniteOptions<FlowRow>(["workflows", "list"], "/api/workflows"),
  );
  const needle = q.trim().toLowerCase();
  const flows = flatItems<FlowRow>(query.data).filter(
    (f) => !needle || f.name.toLowerCase().includes(needle),
  );
  return (
    <>
      <ul className="space-y-1.5">
        {flows.map((f) => (
          <PaletteRow
            key={f.id}
            drop={{ kind: "workflow", refId: f.id, data: { title: f.name } }}
            icon={FlowArrowIcon}
            title={f.name}
            editable={editable}
            onAdd={onAdd}
          />
        ))}
      </ul>
      {query.isSuccess && !flows.length ? <Empty text={t("palette.empty")} /> : null}
      <LoadMore
        hasMore={!!query.hasNextPage}
        loading={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
      />
    </>
  );
}

function RoutinesTab({
  q,
  editable,
  onAdd,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const query = useInfiniteQuery(routinesQueries.list());
  const needle = q.trim().toLowerCase();
  const routines = flatItems(query.data).filter(
    (r) => !needle || r.title.toLowerCase().includes(needle),
  );
  return (
    <>
      <ul className="space-y-1.5">
        {routines.map((r) => (
          <PaletteRow
            key={r.id}
            drop={{ kind: "routine", refId: r.id, data: { title: r.title } }}
            icon={ClockCountdownIcon}
            title={r.title}
            editable={editable}
            onAdd={onAdd}
          />
        ))}
      </ul>
      {query.isSuccess && !routines.length ? <Empty text={t("palette.empty")} /> : null}
      <LoadMore
        hasMore={!!query.hasNextPage}
        loading={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
      />
    </>
  );
}

function PluginsTab({
  q,
  editable,
  onAdd,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const catalog = useQuery(pluginsQueries.catalog());
  const needle = q.trim().toLowerCase();
  const plugins = (catalog.data ?? []).filter(
    (p) => !needle || p.name.toLowerCase().includes(needle),
  );
  return (
    <>
      <ul className="space-y-1.5">
        {plugins.map((p) => (
          <PaletteRow
            key={p.id}
            drop={{ kind: "plugin", refId: p.id, data: { title: p.name } }}
            icon={PlugsConnectedIcon}
            title={p.name}
            sub={p.category}
            editable={editable}
            onAdd={onAdd}
          />
        ))}
      </ul>
      {catalog.isSuccess && !plugins.length ? <Empty text={t("palette.empty")} /> : null}
    </>
  );
}

function MemoryTab({
  q,
  editable,
  onAdd,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const query = useQuery({
    ...memoryQueries.candidates({
      access: "all",
      status: "current,stale",
      sort: "picker",
      label: q,
      limit: PAGE_SIZE,
    }),
    retry: false,
  });
  const items: ListRow[] = query.data?.items ?? [];
  return (
    <>
      <ul className="space-y-1.5">
        {items.map((m) => (
          <PaletteRow
            key={m.id}
            drop={{ kind: "memory", refId: m.id, data: { slug: m.slug, title: m.title } }}
            icon={BooksIcon}
            title={m.title}
            sub={m.howto || undefined}
            editable={editable}
            onAdd={onAdd}
          />
        ))}
      </ul>
      {query.isSuccess && !items.length ? <Empty text={t("palette.empty")} /> : null}
      {query.data?.nextCursor ? <Empty text={t("palette.searchForMore")} /> : null}
    </>
  );
}

function ArtifactsTab({
  q,
  editable,
  onAdd,
}: {
  q: string;
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const query = useInfiniteQuery(artifactsQueries.list(q ? { q } : {}));
  const items = flatItems(query.data);
  return (
    <>
      <ul className="space-y-1.5">
        {items.map((a) => (
          <PaletteRow
            key={a.id}
            drop={{ kind: "artifact", refId: a.id, data: { title: a.title, kind: a.kind } }}
            icon={PackageIcon}
            title={a.title}
            sub={a.fileName}
            editable={editable}
            onAdd={onAdd}
          />
        ))}
      </ul>
      {query.isSuccess && !items.length ? <Empty text={t("palette.empty")} /> : null}
      <LoadMore
        hasMore={!!query.hasNextPage}
        loading={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
      />
    </>
  );
}

/**
 * What can go on the board: new notes, sketches and frames, pictures from the computer, and the bots, chats, memory and artifacts the
 * person already has. Click one to add it at the centre of the screen, or drag it to where it should go.
 */
export function CanvasPalette({
  editable,
  onAdd,
  onUpload,
  onNewChat,
}: {
  editable: boolean;
  onAdd: (drop: PaletteDrop) => void;
  onUpload: (files: File[]) => void;
  onNewChat: (bot: Bot) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const [tab, setTab] = useState<Tab>("add");
  const panelId = useId();
  const options = useMemo(() => TABS.map((id) => ({ id, label: t(TAB_KEY[id]) })), [t]);
  const [text, setText] = useState("");
  // The search runs a moment behind what is typed, so each key does not send a request.
  const q = useDeferredValue(text.trim());
  return (
    <aside
      className="flex w-64 shrink-0 flex-col border-r bg-background"
      aria-label={t("palette.label")}
    >
      <TabList
        label={t("palette.label")}
        value={tab}
        options={options}
        onChange={setTab}
        panelId={panelId}
        className="flex flex-wrap gap-1 border-b p-2"
        tabClassName={(active) =>
          cn(
            "rounded-md px-2 py-1 text-xs",
            active
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-muted-foreground hover:text-foreground",
          )
        }
      />
      {tab !== "add" ? (
        <div className="border-b p-2">
          <Input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("palette.search")}
            aria-label={t("palette.search")}
          />
        </div>
      ) : null}
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(panelId, tab)}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2"
      >
        {!editable ? (
          <p className="text-xs text-muted-foreground">{t("palette.readOnly")}</p>
        ) : null}
        {tab === "add" ? <AddTab editable={editable} onAdd={onAdd} onUpload={onUpload} /> : null}
        {tab === "bots" ? (
          <BotsTab q={q} editable={editable} onAdd={onAdd} onNewChat={onNewChat} />
        ) : null}
        {tab === "chats" ? <ChatsTab q={q} editable={editable} onAdd={onAdd} /> : null}
        {tab === "plugins" ? <PluginsTab q={q} editable={editable} onAdd={onAdd} /> : null}
        {tab === "routines" ? <RoutinesTab q={q} editable={editable} onAdd={onAdd} /> : null}
        {tab === "workflows" ? <WorkflowsTab q={q} editable={editable} onAdd={onAdd} /> : null}
        {tab === "rooms" ? <RoomsTab q={q} editable={editable} onAdd={onAdd} /> : null}
        {tab === "memory" ? <MemoryTab q={q} editable={editable} onAdd={onAdd} /> : null}
        {tab === "artifacts" ? <ArtifactsTab q={q} editable={editable} onAdd={onAdd} /> : null}
      </div>
    </aside>
  );
}

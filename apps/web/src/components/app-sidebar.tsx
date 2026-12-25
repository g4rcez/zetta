import { Link, useRouterState } from "@tanstack/react-router";
import {
  BellIcon,
  ChatCircleIcon,
  DotsThreeIcon,
  HashIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RobotIcon,
  SidebarSimpleIcon,
} from "@phosphor-icons/react";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";

import { cn } from "@zetta/ui/lib/utils";
import { ActionHint } from "@/components/action-hint";
import { BotAvatar } from "@/components/bot-avatar";
import { DisconnectedMark } from "@/components/disconnected-mark";
import { useNearEnd } from "@/components/load-more";
import { MenuItem, Menu, MenuSeparator } from "@/components/ui";
import { useToggleAgents } from "@/features/agents/pause-agents";
import { useAttentionSummary } from "@/features/attention/summary";
import { useBotNeed } from "@/features/chat/bot-need";
import type { Bot, BotChatMap } from "@/features/chat/chat-client";
import { SidebarTree, useSidebarLocation, useSidebarNavigation } from "@/features/chat/sidebar";
import { botActivity, listSidebarBots } from "@/features/chat/sidebar-bot-list";
import { useSidebarBots, useSidebarData } from "@/features/chat/sidebar-data";
import { useBot, useChief } from "@/features/chat/use-bots";
import { useRoomsWaiting } from "@/features/discussions/rooms-section";
import { SIDEBAR_LIMITS, usePreferences, useSidebarSide } from "@/features/preferences/preferences";
import { UpdateMark } from "@/features/updates/update-mark";
import { WorkspaceSwitcher } from "@/features/workspace/workspace-switcher";
import { useTranslation } from "@/i18n";

import { Logo } from "./logo";
import { railRow, railRowActive } from "./rail-row";
import { ResizeHandle } from "./resize-handle";
import { SidebarLauncher } from "./sidebar-launcher";
import UserMenu from "./user-menu";

const RAIL_WIDTH = 56;
/** How long the fold spring takes: the same number as `--duration-spring` in index.css. */
const FOLD_MS = 550;

/** Shows the name of a rail item beside the collapsed rail, with its icon. */
function RailHint({
  label,
  icon,
  children,
}: {
  label: string;
  icon: ReactNode;
  children: ReactElement;
}) {
  const side = useSidebarSide();
  return (
    <ActionHint
      side={side === "right" ? "left" : "right"}
      label={
        <span className="flex items-center gap-2 text-sm font-medium">
          {icon}
          {label}
        </span>
      }
    >
      {children}
    </ActionHint>
  );
}

/** The Inbox: a bell with the count of things that need the person. Amber is only for that (DESIGN.md "The Attention Rule"). */
function InboxBell({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation(["shell"]);
  const unread = useAttentionSummary()?.unread ?? 0;
  const active = useRouterState({ select: (s) => s.location.pathname.startsWith("/catch-up") });
  const label = unread ? t("sidebar.inboxUnread", { count: unread }) : t("sidebar.inbox");
  return (
    <ActionHint label={label} side={collapsed ? "right" : "bottom"}>
      <Link
        to="/catch-up"
        aria-label={label}
        aria-current={active ? "page" : undefined}
        // The row clips what leaves it; the count sits over the corner.
        className={cn(railRow, "w-8 shrink-0 overflow-visible", active && railRowActive)}
      >
        <BellIcon className="size-4.5" aria-hidden="true" />
        {unread > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-attention px-1 text-center text-xs leading-4 font-semibold text-attention-foreground tabular-nums"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </Link>
    </ActionHint>
  );
}

/** The one "+": a chat with the open bot (or the chief), a new bot or a new room. */
function NewMenu() {
  const { t } = useTranslation(["shell"]);
  const { botId } = useSidebarLocation();
  const { toDraft, toNewBot, toNewRoom } = useSidebarNavigation();
  const { chief } = useChief();
  const chatBot = botId ?? chief?.id;
  const { bot } = useBot(chatBot);
  const chatName = bot?.name;
  const newChat = chatName
    ? t("sidebar.newChatWith", { name: chatName })
    : t("sidebar.newChatWithChief");
  return (
    <Menu
      asChild
      hover={false}
      title=""
      floatingClassName="w-56"
      label={
        <ActionHint label={t("sidebar.newMenu")} side="bottom">
          <button type="button" aria-label={t("sidebar.newMenu")} className={cn(railRow, "w-8")}>
            <PlusIcon className="size-4.5" aria-hidden="true" />
          </button>
        </ActionHint>
      }
    >
      {chatBot && (
        <MenuItem title={newChat} onClick={() => toDraft(chatBot)}>
          <ChatCircleIcon />
          {newChat}
        </MenuItem>
      )}
      <MenuItem title={t("sidebar.newBot")} onClick={toNewBot}>
        <RobotIcon />
        {t("sidebar.newBot")}
      </MenuItem>
      <MenuItem title={t("sidebar.newRoom")} onClick={toNewRoom}>
        <HashIcon />
        {t("sidebar.newRoom")}
      </MenuItem>
    </Menu>
  );
}

/** What the account menu holds for the sidebar: pause everything. */
function SidebarAccountItems() {
  const { t } = useTranslation(["shell"]);
  const { paused, busy, toggle } = useToggleAgents();
  const label = paused ? t("agents.resume") : t("agents.pause");
  return (
    <>
      <MenuItem title={label} disabled={busy} onClick={() => void toggle()}>
        {paused ? <PlayIcon /> : <PauseIcon />}
        {label}
      </MenuItem>
      <MenuSeparator />
    </>
  );
}

/** Folds the sidebar into the rail, and back. It sits in the footer in both, on the side the sidebar is. */
function FoldButton({ onFold }: { onFold: () => void }) {
  const { t } = useTranslation(["shell"]);
  const { preferences, set } = usePreferences();
  const side = useSidebarSide();
  const collapsed = preferences.railMode === "collapsed";
  const label = collapsed ? t("sidebar.expand") : t("sidebar.collapse");
  const away = side === "right" ? "left" : "right";
  return (
    <ActionHint label={label} side={collapsed ? away : "top"}>
      <button
        type="button"
        aria-label={label}
        onClick={() => {
          onFold();
          set({ railMode: collapsed ? "expanded" : "collapsed" });
        }}
        className={cn(railRow, !collapsed && "h-9 w-9 min-w-9")}
      >
        <SidebarSimpleIcon
          className={cn(
            "size-4.5 shrink-0 text-muted-foreground",
            side === "right" && "-scale-x-100",
          )}
          aria-hidden="true"
        />
      </button>
    </ActionHint>
  );
}

/** The mark of a bot that waits for the person; `nameKey` says it with the bot's name, for screen readers. */
const RAIL_DOT = {
  disconnected: { nameKey: "shell:sidebar.botDisconnected", className: "" },
  needs: { nameKey: "shell:sidebar.botNeeds", className: "border border-sidebar bg-attention" },
  turn: { nameKey: "shell:sidebar.botTurn", className: "border-2 border-attention bg-sidebar" },
  failed: { nameKey: "shell:sidebar.botFailed", className: "border border-sidebar bg-destructive" },
} as const;

function RailBot({
  bot,
  botChats,
  current,
  onOpen,
}: {
  bot: Bot;
  botChats: BotChatMap;
  current: boolean;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation(["shell"]);
  const need = useBotNeed(bot.id, botChats);
  const dot = need && RAIL_DOT[need.kind];
  const blocked = !bot.canEdit && !bot.onboarded;
  return (
    <li>
      {/* A disabled button gets no mouse events, so the hint hangs on a wrapper and the button lets the pointer through. */}
      <RailHint label={bot.name} icon={<BotAvatar bot={bot} size={16} />}>
        <span className="block">
          <button
            type="button"
            disabled={blocked}
            aria-current={current ? "page" : undefined}
            onClick={() => onOpen(bot.id)}
            className={cn(
              railRow,
              "size-10",
              current && railRowActive,
              "disabled:pointer-events-none disabled:opacity-50",
            )}
          >
            <BotAvatar bot={bot} size={28} />
            <span className="sr-only">{dot ? t(dot.nameKey, { name: bot.name }) : bot.name}</span>
            {need?.kind === "disconnected" ? (
              <span aria-hidden="true" className="absolute top-0 right-0">
                <DisconnectedMark />
              </span>
            ) : (
              dot && (
                <span
                  aria-hidden="true"
                  className={cn("absolute top-0.5 right-0.5 size-2 rounded-full", dot.className)}
                />
              )
            )}
          </button>
        </span>
      </RailHint>
    </li>
  );
}

/** The end of the rail's bots: the next page loads when scrolled to, or on a press. An icon, since the rail has no room for words. */
function RailMore({
  hasMore,
  loading,
  onMore,
}: {
  hasMore: boolean;
  loading: boolean;
  onMore: () => void;
}) {
  const { t } = useTranslation(["shell"]);
  const end = useNearEnd<HTMLLIElement>(() => {
    if (hasMore && !loading) onMore();
  }, loading);
  const label = t("list.loadMore");
  return (
    <li ref={end}>
      {hasMore && (
        <ActionHint label={label}>
          <button
            type="button"
            aria-label={label}
            disabled={loading}
            onClick={onMore}
            className={cn(railRow, "size-10")}
          >
            <DotsThreeIcon className="size-4.5" aria-hidden="true" />
          </button>
        </ActionHint>
      )}
    </li>
  );
}

/** The collapsed rail shows each bot as its avatar, in the same order as the full sidebar, with its "waits for you" dot kept. */
function RailBots() {
  const { t } = useTranslation(["shell"]);
  const { botChats } = useSidebarData();
  const { preferences } = usePreferences();
  const { botId } = useSidebarLocation();
  const { toBot } = useSidebarNavigation();
  const { bots, hasMore, loadingMore, more } = useSidebarBots(botId);
  const list = listSidebarBots(bots, botActivity(botChats), {
    order: preferences.botOrder,
    pinned: preferences.sidebarBots,
  });
  return (
    <ul aria-label={t("sidebar.bots")} className="flex flex-col items-center gap-1">
      {list.map((b) => (
        <RailBot key={b.id} bot={b} botChats={botChats} current={b.id === botId} onOpen={toBot} />
      ))}
      <RailMore hasMore={hasMore} loading={loadingMore} onMore={more} />
    </ul>
  );
}

/** The collapsed rail's way into rooms; the amber dot keeps "a room needs you" visible when the room list is hidden. */
function RailRooms() {
  const { t } = useTranslation(["shell"]);
  const waiting = useRoomsWaiting();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = pathname === "/rooms" || pathname.startsWith("/rooms/");
  return (
    <RailHint label={t("sidebar.rooms")} icon={<HashIcon className="size-4" aria-hidden="true" />}>
      <Link
        to="/rooms"
        search={{}}
        aria-current={active ? "page" : undefined}
        className={cn(railRow, active && railRowActive)}
      >
        <HashIcon className="size-4 shrink-0" aria-hidden="true" />
        <span className="sr-only">
          {waiting ? t("sidebar.roomsWaiting", { count: waiting }) : t("sidebar.rooms")}
        </span>
        {waiting > 0 && (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 size-2 rounded-full border border-sidebar bg-attention"
          />
        )}
      </Link>
    </RailHint>
  );
}

/**
 * The one app sidebar (DESIGN.md "Sidebar structure"), built around the bots: the workspace row with Inbox and "+", the search, the
 * Bots | Rooms switch with its list, then "All pages" and the account. `collapsed` is the 56px rail of icons and bot avatars;
 * `mobile` drops the resize and collapse controls (it lives in a sheet).
 */
export function AppSidebar({
  onSearch,
  mobile = false,
}: {
  onSearch: () => void;
  mobile?: boolean;
}) {
  const { t } = useTranslation(["shell"]);
  const { preferences, set } = usePreferences();
  const collapsed = !mobile && preferences.railMode === "collapsed";
  const onRight = preferences.sidebarSide === "right";
  const width = mobile ? undefined : collapsed ? RAIL_WIDTH : preferences.railWidth;
  // Motion only after a press of the fold button: dragging the edge and loading the saved width stay instant. A new press restarts the count.
  const [fold, setFold] = useState(0);
  useEffect(() => {
    if (!fold) return;
    const done = setTimeout(() => setFold(0), FOLD_MS);
    return () => clearTimeout(done);
  }, [fold]);
  return (
    <aside
      aria-label={t("sidebar.label")}
      style={{ width }}
      className={cn(
        "relative flex h-full min-h-0 shrink-0 flex-col bg-sidebar text-sidebar-foreground",
        onRight && "items-end",
        mobile && "w-full",
        fold > 0 && "sidebar-folding",
      )}
    >
      {/* Laid out at the final width from the first frame, so the rows never reflow while the edge of the aside moves over them. */}
      <div
        data-mode={collapsed ? "collapsed" : "expanded"}
        style={{ width }}
        className={cn("sidebar-content flex min-h-0 flex-1 flex-col", mobile && "w-full")}
      >
        <div
          className={cn(
            "flex shrink-0 gap-1",
            collapsed ? "flex-col items-center px-2 py-2" : "h-13 items-center pr-3 pl-4",
          )}
        >
          <ActionHint label={t("sidebar.overview")}>
            <Link
              to="/"
              aria-label={t("sidebar.overview")}
              className="flex shrink-0 items-center rounded-md p-0.5 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Logo size={collapsed ? 24 : 22} tile />
            </Link>
          </ActionHint>
          {/* The workspace this tab works in, and the others the person is in. */}
          <div className={cn(collapsed ? "flex justify-center" : "min-w-0 flex-1")}>
            <WorkspaceSwitcher collapsed={collapsed} />
          </div>
          <InboxBell collapsed={collapsed} />
          {collapsed && (
            <RailHint
              label={t("sidebar.search")}
              icon={<MagnifyingGlassIcon className="size-4" aria-hidden="true" />}
            >
              <button
                type="button"
                onClick={onSearch}
                aria-label={t("sidebar.search")}
                aria-keyshortcuts="Meta+K Control+K"
                className={cn(railRow, "w-8")}
              >
                <MagnifyingGlassIcon className="size-4" aria-hidden="true" />
              </button>
            </RailHint>
          )}
          <NewMenu />
        </div>
        {collapsed ? (
          <div className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-x-hidden overflow-y-auto px-2 py-2 [scrollbar-width:none] hover:[scrollbar-width:thin]">
            <RailBots />
            <span aria-hidden="true" className="h-px w-6 shrink-0 bg-sidebar-border" />
            <RailRooms />
          </div>
        ) : (
          <SidebarTree onSearch={onSearch} />
        )}
        <div
          className={cn(
            "flex shrink-0 flex-col gap-px p-2",
            collapsed && "items-center border-t border-sidebar-border",
          )}
        >
          <UpdateMark collapsed={collapsed} />
          <div className={cn("flex gap-1", collapsed ? "flex-col items-center" : "items-center")}>
            <div className={cn(!collapsed && "min-w-0 flex-1")}>
              <SidebarLauncher collapsed={collapsed} />
            </div>
            {!mobile && <FoldButton onFold={() => setFold((n) => n + 1)} />}
          </div>
          <UserMenu rail={collapsed ? "collapsed" : "expanded"}>
            <SidebarAccountItems />
          </UserMenu>
        </div>
      </div>
      {!mobile && !collapsed && (
        <ResizeHandle
          edge={onRight ? "left" : "right"}
          label={t("sidebar.resize")}
          value={preferences.railWidth}
          {...SIDEBAR_LIMITS.railWidth}
          onChange={(railWidth) => set({ railWidth })}
        />
      )}
    </aside>
  );
}

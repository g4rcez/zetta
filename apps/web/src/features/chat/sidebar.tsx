import { useNavigate, useRouterState } from "@tanstack/react-router";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { motion } from "motion/react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { cn } from "@zetta/ui/lib/utils";
import { Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { RoomsSection, useRoomsWaiting } from "../discussions/rooms-section";
import { openBot } from "../engine-accounts/sign-in-prompt";

import { chatToOpen } from "./bot-need";
import { SidebarBots } from "./sidebar-bots";
import { useChatRow, useSidebarData } from "./sidebar-data";
import { useChief } from "./use-bots";

/** Every row the arrow keys stop on: the bot and room rows, and the "All" link under them. */
const ROWS = "[data-chat-row]";
/** The rows that count as a match for the search: the same, without the "All bots" and "All rooms" links. */
const MATCHES = "[data-chat-row]:not([data-extra])";

/** ArrowUp/ArrowDown walk the visible rows, Home and End jump to the first and last, so the list works without the mouse. */
function walkRows(e: KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowUp", "ArrowDown", "Home", "End"];
  if (e.altKey || e.metaKey || e.ctrlKey || !keys.includes(e.key)) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(ROWS)];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  const to =
    e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : at + (e.key === "ArrowUp" ? -1 : 1);
  rows[to]?.focus();
}

/** How many rows match while the search has text; undefined otherwise. It counts the rows on screen, after a short pause so a burst of changes says one thing. */
function useMatchCount(list: RefObject<HTMLElement | null>, query: string, tab: SidebarTab) {
  const [found, setFound] = useState<number>();
  useEffect(() => {
    const el = list.current;
    if (!query || !el) {
      setFound(undefined);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const count = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setFound(el.querySelectorAll(MATCHES).length), 200);
    };
    count();
    const watch = new MutationObserver(count);
    watch.observe(el, { childList: true, subtree: true });
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [list, query, tab]);
  return found;
}

/** Which bot and chat the URL has open, so every page's sidebar marks the same row. */
export function useSidebarLocation() {
  const { chief } = useChief();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const draftBot = useRouterState({
    select: (s) => (s.location.search as { bot?: string }).bot,
  });
  const open = /^\/chat\/([^/]+)$/.exec(pathname)?.[1];
  const chatId = open && open !== "new" ? open : undefined;
  const onChatPage = pathname === "/chat" || pathname.startsWith("/chat/");
  const { row } = useChatRow(chatId);
  const botId = chatId ? row?.botId : onChatPage ? (draftBot ?? chief?.id) : undefined;
  return { botId, chatId };
}

/** Navigation shared by every sidebar entry point. */
export function useSidebarNavigation() {
  const navigate = useNavigate();
  const { botChats } = useSidebarData();
  const toChat = useCallback(
    (chatId: string) => void navigate({ to: "/chat/{-$chatId}", params: { chatId }, search: {} }),
    [navigate],
  );
  const toDraft = useCallback(
    (bot: string) =>
      void navigate({ to: "/chat/{-$chatId}", params: { chatId: "new" }, search: { bot } }),
    [navigate],
  );
  // Picking a bot opens its latest conversation, or an empty draft when it has none. A disconnected bot asks for its sign-in first.
  const toBot = useCallback(
    (bot: string) => {
      const latest = chatToOpen(botChats, bot);
      openBot(bot, () => (latest ? toChat(latest.id) : toDraft(bot)));
    },
    [botChats, toChat, toDraft],
  );
  const toNewBot = useCallback(() => void navigate({ to: "/bots/new" }), [navigate]);
  const toNewRoom = useCallback(
    () => void navigate({ to: "/rooms", search: { new: true } }),
    [navigate],
  );
  return { toChat, toDraft, toBot, toNewBot, toNewRoom };
}

type SidebarTab = "bots" | "rooms";
const TABS = [
  { id: "bots", labelKey: "chat:sidebar.bots" },
  { id: "rooms", labelKey: "chat:sidebar.rooms" },
] as const satisfies readonly { id: SidebarTab; labelKey: string }[];

/**
 * Which list the sidebar shows. It follows the page (a room page shows Rooms, a chat shows Bots) and the person can switch by hand;
 * the choice holds until they move between the two kinds of page.
 */
function useSidebarTab() {
  const onRooms = useRouterState({
    select: (s) => s.location.pathname === "/rooms" || s.location.pathname.startsWith("/rooms/"),
  });
  const here: SidebarTab = onRooms ? "rooms" : "bots";
  const [tab, setTab] = useState<SidebarTab>(here);
  useEffect(() => setTab(here), [here]);
  return [tab, setTab] as const;
}

/** The Bots | Rooms switch. Left and right arrows move between the two; Rooms carries the dot while a room waits for the person. */
function SidebarTabs({
  tab,
  panelId,
  onTab,
}: {
  tab: SidebarTab;
  panelId: string;
  onTab: (tab: SidebarTab) => void;
}) {
  const { t } = useTranslation(["chat"]);
  const waiting = useRoomsWaiting();
  return (
    <div
      role="tablist"
      aria-label={t("sidebar.show")}
      className="mx-3 mb-2 grid shrink-0 grid-cols-2 gap-0.5 rounded-lg bg-sidebar-accent p-0.5"
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const next = tab === "bots" ? "rooms" : "bots";
        onTab(next);
        e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
      }}
    >
      {TABS.map(({ id, labelKey }) => (
        <button
          key={id}
          type="button"
          role="tab"
          data-tab={id}
          aria-selected={tab === id}
          aria-controls={panelId}
          tabIndex={tab === id ? 0 : -1}
          onClick={() => onTab(id)}
          className={cn(
            "flex h-7 items-center justify-center gap-1.5 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring",
            tab === id ? "bg-sidebar text-foreground shadow-sm" : "text-muted-foreground",
          )}
        >
          {t(labelKey)}
          {id === "rooms" && waiting > 0 && (
            <>
              <span aria-hidden="true" className="size-2 rounded-full bg-attention" />
              <span className="sr-only">{t("sidebar.roomsWaiting", { count: waiting })}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

/**
 * The middle of the app sidebar: the search, the Bots | Rooms switch and the list of the chosen one. Chats are not listed here: a bot
 * opens its latest chat, and the chat header switches between the rest. `onSearch` opens the command palette, for what the lists lack.
 */
export function SidebarTree({ onSearch }: { onSearch: () => void }) {
  const { t } = useTranslation(["chat"]);
  const { botId } = useSidebarLocation();
  const { toBot, toDraft } = useSidebarNavigation();
  const [tab, setTab] = useSidebarTab();
  const [query, setQuery] = useState("");
  const list = useRef<HTMLElement>(null);
  const panelId = useId();
  const q = query.trim().toLowerCase();
  const matches = useMatchCount(list, q, tab);
  const matchText =
    matches === undefined
      ? ""
      : matches === 0
        ? t("sidebar.noMatches")
        : t("sidebar.matches", { count: matches });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pb-2">
        <Input
          type="search"
          size="small"
          title={tab === "bots" ? t("sidebar.searchBots") : t("sidebar.searchRooms")}
          hiddenLabel
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("sidebar.search")}
          left={<MagnifyingGlassIcon aria-hidden="true" className="size-4" />}
        />
        <p role="status" aria-live="polite" className="sr-only">
          {matchText}
        </p>
      </div>
      <SidebarTabs tab={tab} panelId={panelId} onTab={setTab} />
      {/* `layoutScroll`: the rows are measured for dragging inside a box that scrolls. */}
      <motion.nav
        layoutScroll
        ref={list}
        id={panelId}
        onKeyDown={walkRows}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-2 [scrollbar-width:thin]"
        aria-label={tab === "bots" ? t("sidebar.bots") : t("sidebar.rooms")}
      >
        {tab === "bots" ? (
          <SidebarBots query={q} botId={botId} onBot={toBot} onNewChat={toDraft} />
        ) : (
          <RoomsSection query={q} />
        )}
        {matches === 0 && (
          <div className="px-2.5 py-2 text-sm text-muted-foreground">
            <p>{tab === "bots" ? t("sidebar.noBotsMatch") : t("sidebar.noRoomsMatch")}</p>
            <button
              type="button"
              onClick={onSearch}
              className="mt-1 rounded text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {t("sidebar.searchEverything")}
            </button>
          </div>
        )}
      </motion.nav>
    </div>
  );
}

import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { PAGE_LIMIT_DEFAULT } from "@zetta/core/page";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { toast } from "@/lib/notify";
import { flatItems, type Pages } from "@/lib/page";

import { pollEvery } from "@/lib/query-policy";

import {
  discussionsQueries,
  type DiscussionListItem,
  type RoomFilters,
} from "../discussions/discussions-api";
import { usePreferences } from "../preferences/preferences";
import { cachedListedChat, findChat } from "./chat-cache";
import {
  chatClient,
  errorMessage,
  type BotChatMap,
  type Conversation,
  type Folder,
} from "./chat-client";
import { chatQueries } from "./chat-queries";
import { useBots, useChief, type BotFilters } from "./use-bots";

type Value = {
  /** The loaded pages of the chat list, not every chat: what a screen needs from all of them comes from `botChats`. */
  chats: Conversation[];
  botChats: BotChatMap;
  /** The first page of the list and the per-bot answer are both here. */
  chatsLoaded: boolean;
  spaces: Folder[];
  addSpace: (name: string, parentId?: string) => void;
  reloadRooms: () => Promise<void>;
  /** Call after a team is created, saved or deleted. */
  reloadTeams: () => Promise<void>;
  /** Starts loading the sidebar data (once) and returns nothing to clean up. */
  load: () => void;
};

const Ctx = createContext<Value | null>(null);

const NONE: never[] = [];
const NO_BOT_CHATS: BotChatMap = {};

/**
 * What the shared sidebar shows besides the bots (chats, folders), kept in the query cache so moving between Chat and Rooms does not
 * reload it. It lives inside the signed-in layout, so signing out drops it. Nothing loads until a page asks. The bots are read with
 * `useSidebarBots` below and `use-bots.ts`.
 */
export function SidebarDataProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [requested, setRequested] = useState(false);
  const fail = useCallback((e: unknown) => toast.error(errorMessage(e)), []);

  const chatsQuery = useInfiniteQuery({ ...chatQueries.conversations(), enabled: requested });
  const botChatsQuery = useQuery({ ...chatQueries.botChats(), enabled: requested });
  const spacesQuery = useQuery({ ...chatQueries.folders(), enabled: requested });
  const loadError = chatsQuery.error ?? botChatsQuery.error ?? spacesQuery.error;
  useEffect(() => {
    if (loadError) fail(loadError);
  }, [loadError, fail]);

  const spacesKey = chatQueries.folders().queryKey;
  const chats = useMemo(() => flatItems(chatsQuery.data), [chatsQuery.data]);
  const botChats = botChatsQuery.data ?? NO_BOT_CHATS;
  const chatsLoaded = chatsQuery.isSuccess && botChatsQuery.isSuccess;
  const spaces = spacesQuery.data ?? NONE;

  const load = useCallback(() => setRequested(true), []);

  const addSpace = useCallback(
    (name: string, parentId?: string) =>
      void chatClient
        .createFolder(name, parentId)
        .then((w) => qc.setQueryData<Folder[]>(spacesKey, (s) => [...(s ?? []), w]), fail),
    [qc, spacesKey, fail],
  );
  const reloadRooms = useCallback(
    () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["discussions", "list"] }),
        qc.invalidateQueries({ queryKey: discussionsQueries.summary().queryKey }),
      ]).then(() => {}),
    [qc],
  );
  const reloadTeams = useCallback(() => qc.invalidateQueries({ queryKey: ["teams"] }), [qc]);

  const value = useMemo<Value>(
    () => ({
      chats,
      botChats,
      chatsLoaded,
      spaces,
      addSpace,
      reloadRooms,
      reloadTeams,
      load,
    }),
    [chats, botChats, chatsLoaded, spaces, addSpace, reloadRooms, reloadTeams, load],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function useValue() {
  const v = useContext(Ctx);
  // Not translated: a mistake in the code, never reached in the app.
  if (!v) throw new Error("SidebarDataProvider is missing");
  return v;
}

/** Chats and folders for the shared sidebar. The first caller starts the load. */
export function useSidebarData() {
  const v = useValue();
  useEffect(() => v.load(), [v.load]);
  return v;
}

const RECENT: BotFilters = { order: "recent" };

/**
 * The bots the sidebar and its rail list: the latest active first, a page at a time, plus the ones it must show whatever page they are
 * on: the chief, the pinned, the ones placed by hand, the one open, and the latest active ones by the chats' own account.
 */
export function useSidebarBots(open?: string) {
  const { botChats } = useSidebarData();
  const { preferences } = usePreferences();
  const { chief } = useChief();
  const active = useMemo(
    () =>
      Object.entries(botChats)
        .sort(([, a], [, b]) => b.activeAt.localeCompare(a.activeAt))
        .slice(0, PAGE_LIMIT_DEFAULT)
        .map(([id]) => id),
    [botChats],
  );
  const pages = useBots(
    [chief?.id, open, ...preferences.sidebarBots, ...preferences.botOrder, ...active],
    RECENT,
  );
  useEffect(() => {
    // One toast for the failure, not one per component that lists the bots.
    if (pages.error) toast.error(errorMessage(pages.error), { id: "bots-load" });
  }, [pages.error]);
  return pages;
}

/**
 * One chat by id: from what is loaded, else asked for by id (a chat beyond the loaded pages, a routine's chat, a room's).
 * `listed`: the person's own chat list holds it.
 */
export function useChatRow(id: string | undefined) {
  const { chats, botChats, chatsLoaded } = useSidebarData();
  const qc = useQueryClient();
  const loaded = id ? findChat(chats, botChats, id) : undefined;
  const lookup = useQuery({
    ...chatQueries.conversation(id ?? ""),
    enabled: !!id && chatsLoaded && !loaded,
    retry: false,
    // A row another list holds (the chat switcher, the palette) shows while the answer comes, so the header does not blank.
    placeholderData: () => (id ? cachedListedChat(qc, id) : undefined),
  });
  return {
    row: loaded ?? (id ? lookup.data : undefined),
    listed: !!loaded || lookup.data?.listing === "listed",
    // The server answered: a placeholder is not that answer.
    lookedUp: (lookup.isSuccess && !lookup.isPlaceholderData) || lookup.isError,
  };
}

/** Bots work in the background: refresh often while one is working, slowly otherwise. */
const roomsEvery = (busy: boolean) => pollEvery(3000, 15_000, busy);

/** Reads again every loaded list of rooms and the counts over all of them (call after a write). */
export function useReloadRooms() {
  return useValue().reloadRooms;
}

/** The counts over every room, refreshed while a caller is mounted. `undefined` until the first answer. */
export function useRoomsSummary() {
  return useQuery({
    ...discussionsQueries.summary(),
    refetchInterval: (q) => roomsEvery(!!q.state.data?.busy),
  }).data;
}

/**
 * The rooms of one filter, a page at a time, refreshed while a caller is mounted. `rooms` is `undefined` until the first answer,
 * and while the list is switched off.
 */
export function useRoomList(filters: RoomFilters, enabled = true) {
  const query = useInfiniteQuery({
    ...discussionsQueries.list(filters),
    enabled,
    // The list stays on screen while a search is on its way.
    placeholderData: keepPreviousData,
    // An infinite query holds pages, whatever the callback's type says `data` is.
    refetchInterval: (q) =>
      roomsEvery(
        flatItems(q.state.data as unknown as Pages<DiscussionListItem> | undefined).some(
          (d) => d.running || d.queued > 0,
        ),
      ),
  });
  useEffect(() => {
    // One toast per outage, not one per poll or per component that shows the list.
    if (query.isError) toast.error(errorMessage(query.error), { id: "rooms-load" });
  }, [query.isError, query.error]);
  const items = useMemo(() => (query.data ? flatItems(query.data) : undefined), [query.data]);
  return {
    rooms: items ?? (query.isError ? NONE : undefined),
    /** These are still the rows of the filter asked before. */
    stale: query.isPlaceholderData,
    // While the last search's rows still show, "more" would continue the wrong list.
    hasMore: query.hasNextPage && !query.isPlaceholderData,
    loadingMore: query.isFetchingNextPage,
    more: () => void query.fetchNextPage(),
  };
}

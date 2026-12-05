/**
 * Writes to the cached chats. A chat sits in several places at once (the pages of each list, the per-bot answer, its own by-id entry),
 * so every write goes through here. What a write cannot know from the loaded pages, the refetch after it says (`refreshChats`).
 */
import type { QueryClient } from "@tanstack/react-query";

import { flatItems, mapItems, prependItem, removeItem, type Pages } from "@/lib/page";

import type { BotChatMap, BotChats, Conversation } from "./chat-client";
import { chatKeys, chatQueries, type ChatFilters } from "./chat-queries";

const oneKey = (id: string) => chatQueries.conversation(id).queryKey;
const kindOf = (c: Conversation) => c.kind ?? "chat";
const lists = (qc: QueryClient) =>
  qc.getQueriesData<Pages<Conversation>>({ queryKey: chatKeys.lists });

/** The server's list order: pinned, then favorite, then the latest write. */
const listOrder = (a: Conversation, b: Conversation) =>
  Number(!!b.pinned) - Number(!!a.pinned) ||
  Number(!!b.favorite) - Number(!!a.favorite) ||
  b.updatedAt.localeCompare(a.updatedAt) ||
  b.id.localeCompare(a.id);

/** A chat among those loaded: the pages given and the per-bot answer. */
export const findChat = (chats: Conversation[], botChats: BotChatMap, id: string) =>
  chats.find((c) => c.id === id) ??
  Object.values(botChats)
    .flatMap((b) => [b.latest, b.asking, b.newest])
    .find((c) => c?.id === id);

/** A chat as any cached list of open chats holds it. */
export function cachedListedChat(qc: QueryClient, id: string): Conversation | undefined {
  for (const [key, data] of lists(qc)) {
    if ((key[2] as ChatFilters | undefined)?.archived) continue;
    const found = flatItems(data).find((c) => c.id === id);
    if (found) return { ...found, listing: "listed" };
  }
  return undefined;
}

/** The chats of one bot that are loaded, in list order. */
export function loadedOfBot(qc: QueryClient, botId: string): Conversation[] {
  const found = new Map<string, Conversation>();
  for (const filters of [{}, { botId, kind: "chat" }] satisfies ChatFilters[])
    for (const c of flatItems(
      qc.getQueryData<Pages<Conversation>>(chatQueries.conversations(filters).queryKey),
    ))
      if (c.botId === botId) found.set(c.id, c);
  return [...found.values()].sort(listOrder);
}

/** The chat that takes the place of one just removed: the bot's first other plain chat loaded, else its latest. */
export function nextChatOf(qc: QueryClient, gone: Conversation) {
  const plain = flatItems(
    qc.getQueryData<Pages<Conversation>>(
      chatQueries.conversations({ botId: gone.botId, kind: "chat" }).queryKey,
    ),
  ).find((c) => c.id !== gone.id);
  if (plain) return plain;
  const latest = qc.getQueryData<BotChatMap>(chatKeys.bots)?.[gone.botId]?.latest;
  return latest?.id === gone.id ? undefined : latest;
}

/** Changes the entry of each bot; `undefined` drops it. */
export const mapBotChats = (
  qc: QueryClient,
  next: (entry: BotChats, botId: string) => BotChats | undefined,
) =>
  qc.setQueryData<BotChatMap>(
    chatKeys.bots,
    (map) =>
      map &&
      Object.fromEntries(
        Object.entries(map).flatMap(([botId, entry]) => {
          const changed = next(entry, botId);
          return changed ? [[botId, changed]] : [];
        }),
      ),
  );

/** Changes one chat wherever it is cached. */
export function changeChat(qc: QueryClient, id: string, change: (c: Conversation) => Conversation) {
  const next = (c: Conversation) => (c.id === id ? change(c) : c);
  qc.setQueriesData<Pages<Conversation>>({ queryKey: chatKeys.lists }, (data) =>
    mapItems(data, next),
  );
  mapBotChats(qc, (entry) => ({
    ...entry,
    latest: next(entry.latest),
    asking: entry.asking && next(entry.asking),
    newest: entry.newest && next(entry.newest),
  }));
  qc.setQueryData<Conversation>(oneKey(id), (c) => c && change(c));
}

export const patchChat = (qc: QueryClient, id: string, patch: Partial<Conversation>) =>
  changeChat(qc, id, (c) => ({ ...c, ...patch }));

/** Takes a chat out of every list. Its bot's next chat comes from what is loaded. */
export function removeChat(qc: QueryClient, id: string) {
  qc.setQueriesData<Pages<Conversation>>({ queryKey: chatKeys.lists }, (data) =>
    removeItem(data, (c) => c.id === id),
  );
  mapBotChats(qc, (entry, botId) => {
    if (![entry.latest, entry.asking, entry.newest].some((c) => c?.id === id)) return entry;
    const rest = loadedOfBot(qc, botId).filter((c) => c.id !== id);
    const latest = entry.latest.id === id ? rest[0] : entry.latest;
    if (!latest) return undefined;
    const written = rest.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      activeAt: written[0]?.updatedAt ?? entry.activeAt,
      latest,
      asking: entry.asking?.id === id ? rest.find((c) => c.preview?.asks) : entry.asking,
      newest: entry.newest?.id === id ? written.find((c) => kindOf(c) === "chat") : entry.newest,
    };
  });
}

/** Puts a chat the person just made or brought back at the head of every list that holds it. */
export function addChat(qc: QueryClient, chat: Conversation) {
  const row = { ...chat, archived: false };
  for (const [key, data] of lists(qc)) {
    const filters = (key[2] ?? {}) as ChatFilters;
    if (filters.archived)
      qc.setQueryData(
        key,
        removeItem(data, (c) => c.id === row.id),
      );
    else if (
      !(filters.botId && filters.botId !== row.botId) &&
      !(filters.kind && filters.kind !== kindOf(row)) &&
      !filters.q &&
      !flatItems(data).some((c) => c.id === row.id)
    )
      qc.setQueryData(key, prependItem(data, row));
  }
  qc.setQueryData<BotChatMap>(chatKeys.bots, (map) => {
    if (!map) return map;
    const old = map[row.botId];
    return {
      ...map,
      [row.botId]: {
        activeAt: old && old.activeAt > row.updatedAt ? old.activeAt : row.updatedAt,
        latest: row,
        asking: old?.asking ?? (row.preview?.asks ? row : undefined),
        newest: kindOf(row) === "chat" ? row : old?.newest,
      },
    };
  });
  qc.setQueryData<Conversation>(oneKey(row.id), { ...row, listing: "listed" });
}

/** Remembers the cached chats; the answer puts them back, for a write the server refused. */
export function snapshotChats(qc: QueryClient, id: string) {
  const before = [
    ...lists(qc),
    ...qc.getQueriesData({ queryKey: chatKeys.bots, exact: true }),
    ...qc.getQueriesData({ queryKey: oneKey(id), exact: true }),
  ];
  return () => {
    for (const [key, data] of before) qc.setQueryData(key, data);
  };
}

/** Reads again the loaded lists and the per-bot answer: what is on screen now, the rest when it is next shown. */
export const refreshChats = (qc: QueryClient) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: chatKeys.lists }),
    qc.invalidateQueries({ queryKey: chatKeys.bots, exact: true }),
  ]);

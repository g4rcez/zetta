/**
 * Writes to the cached bots. A bot sits in several places at once (the pages of each list, its own by-id entry, the whole set of the
 * teams canvas), so every write goes through here.
 */
import type { QueryClient } from "@tanstack/react-query";

import { mapItems, removeItem, type Pages } from "@/lib/page";
import type { Bot } from "./chat-client";
import { botKeys, type BotFilters } from "./use-bots";

const lists = (qc: QueryClient) => qc.getQueriesData<Pages<Bot>>({ queryKey: botKeys.list });
const oneKey = (id: string) => [...botKeys.one, id];

/** Changes a bot wherever it is cached. */
export function changeBot(qc: QueryClient, id: string, change: (bot: Bot) => Bot) {
  const next = (b: Bot) => (b.id === id ? change(b) : b);
  qc.setQueriesData<Pages<Bot>>({ queryKey: botKeys.list }, (data) => mapItems(data, next));
  qc.setQueryData<Bot | null>(oneKey(id), (b) => b && change(b));
  qc.setQueryData<Bot[]>(botKeys.all, (all) => all?.map(next));
}

/** A bot just made: after the ones already loaded when the list is whole, since it is the newest and has no chat yet. */
export function addBot(qc: QueryClient, bot: Bot) {
  qc.setQueryData<Bot | null>(oneKey(bot.id), bot);
  for (const [key, data] of lists(qc)) {
    const filters = (key[2] ?? {}) as BotFilters;
    const whole = !data?.pages.at(-1)?.nextCursor;
    const unfiltered = Object.keys(filters).every((name) => name === "order");
    if (!data || !whole || !unfiltered) {
      void qc.invalidateQueries({ queryKey: key, exact: true });
      continue;
    }
    if (data.pages.some((p) => p.items.some((b) => b.id === bot.id))) continue;
    qc.setQueryData<Pages<Bot>>(key, {
      ...data,
      pages: data.pages.map((p, i) =>
        i === data.pages.length - 1 ? { ...p, items: [...p.items, bot] } : p,
      ),
    });
  }
  qc.setQueryData<Bot[]>(botKeys.all, (all) =>
    all && !all.some((b) => b.id === bot.id) ? [...all, bot] : all,
  );
  void qc.invalidateQueries({ queryKey: botKeys.summary });
}

/** A deleted bot leaves every list. */
export function removeBot(qc: QueryClient, id: string) {
  qc.setQueriesData<Pages<Bot>>({ queryKey: botKeys.list }, (data) =>
    removeItem(data, (b) => b.id === id),
  );
  qc.setQueryData<Bot | null>(oneKey(id), null);
  qc.setQueryData<Bot[]>(botKeys.all, (all) => all?.filter((b) => b.id !== id));
  void qc.invalidateQueries({ queryKey: botKeys.summary });
}

/** Reads the loaded bots again: what is on screen now, the rest when it is next shown. Statuses and per-bot settings stay. */
export const refreshBots = (qc: QueryClient) =>
  Promise.all(Object.values(botKeys).map((queryKey) => qc.invalidateQueries({ queryKey })));

import { ActionHint } from "@/components/action-hint";
import {
  ArchiveIcon,
  ArrowsLeftRightIcon,
  CaretDownIcon,
  CheckIcon,
  DotsThreeIcon,
  PencilSimpleIcon,
  PlusIcon,
  StarIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { cn } from "@zetta/ui/lib/utils";
import { LoadMore } from "@/components/load-more";
import { Button, Dropdown, MENU_DANGER, Menu, MenuItem, MenuSeparator } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { useDebounced } from "../search/use-debounced";
import type { Conversation } from "./chat-client";
import { chatQueries, type ChatFilters } from "./chat-queries";

type View = "open" | "archived";
/** The search asks the server once typing pauses; what is loaded narrows at once. */
const SEARCH_PAUSE_MS = 200;

/** The bot's chats of one view, a page at a time; `q` searches the titles on the server. */
function useBotChats(botId: string, view: View, query: string, shown: boolean) {
  const typed = useDebounced(query, SEARCH_PAUSE_MS);
  const q = query ? typed || undefined : undefined;
  const options = chatQueries.conversations(
    view === "archived" ? { botId, archived: "true", q } : { botId, kind: "chat", q },
  );
  const result = useInfiniteQuery({
    ...options,
    // The first page of the open chats is read even while closed: deleting the open chat moves to the next one.
    enabled: view === "open" || shown,
    // The last search's rows stay while the next one loads; never another bot's or another view's.
    placeholderData: (previous, last) => {
      const was = last?.queryKey[2] as ChatFilters | undefined;
      const is = options.queryKey[2] as ChatFilters;
      return was?.botId === is.botId && was?.archived === is.archived ? previous : undefined;
    },
  });
  return {
    rows: flatItems(result.data),
    // The answer for what is typed now is not here yet.
    pending: result.isPending || result.isPlaceholderData || (typed !== query && query !== ""),
    failed: result.isError,
    hasMore: result.hasNextPage && !result.isPlaceholderData,
    loadingMore: result.isFetchingNextPage,
    more: () => void result.fetchNextPage(),
  };
}

/**
 * The chat switcher in the chat header (DESIGN.md "Chat"): the open chat's title opens a combobox with a search field, the
 * bot's chats (or its archived chats, which come back when opened) and "New chat". The `⋯` beside it renames, archives or
 * deletes the open chat.
 */
export function ThreadTabs({
  current,
  botId,
  chatId,
  onOpen,
  onNew,
  onUpdate,
  onDelete,
  onMove,
}: {
  /** The open chat, when it is one the person can rename, archive or delete. */
  current: Conversation | undefined;
  botId: string;
  chatId: string | undefined;
  onOpen: (id: string) => void;
  onNew: () => void;
  onUpdate: (
    chat: Conversation,
    patch: { title?: string; archived?: boolean; favorite?: boolean },
  ) => void;
  onDelete: (chat: Conversation) => void;
  /** Opens the picker that moves the chat to another bot. */
  onMove: (chat: Conversation) => void;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const [renaming, setRenaming] = useState(false);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("open");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const found = useBotChats(botId, view, query.trim(), open);
  const listId = useId();
  useEffect(() => setRenaming(false), [chatId]);
  useEffect(() => {
    if (open) return;
    setQuery("");
    setView("open");
  }, [open]);
  const q = query.trim().toLowerCase();
  const list = found.rows.filter((c) => !q || c.title.toLowerCase().includes(q));
  useEffect(() => setActive(0), [q, view]);
  const optionId = (id: string) => `${listId}-${id}`;
  const choose = (c: Conversation) => {
    if (view === "archived") onUpdate(c, { archived: false });
    onOpen(c.id);
    setOpen(false);
  };

  if (renaming && current) {
    return (
      <input
        autoFocus
        aria-label={t("switcher.name")}
        defaultValue={current.title}
        maxLength={120}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setRenaming(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setRenaming(false);
          if (e.key === "Enter") {
            const title = e.currentTarget.value.trim();
            if (title && title !== current.title) onUpdate(current, { title });
            setRenaming(false);
          }
        }}
        className="h-8 min-w-0 flex-1 rounded-md border border-field bg-card px-2 text-base outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
      />
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Dropdown
        open={open}
        onChange={setOpen}
        aria-label={t("switcher.label")}
        buttonProps={{
          className:
            // The first line of the header: the open chat in the foreground colour, with the bot, who can see it and its status on the line under.
            "flex h-8 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
        }}
        trigger={
          <>
            <span className="truncate">{current?.title ?? t("switcher.newChat")}</span>
            <span className="sr-only">{t("switcher.hint")}</span>
            <CaretDownIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
          </>
        }
      >
        <div className="flex w-80 max-w-[calc(100vw-4rem)] flex-col gap-1 text-sm">
          <input
            autoFocus
            role="combobox"
            aria-label={view === "archived" ? t("switcher.searchArchived") : t("switcher.search")}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={list[active] ? optionId(list[active].id) : undefined}
            placeholder={
              view === "archived"
                ? t("switcher.searchArchivedPlaceholder")
                : t("switcher.searchPlaceholder")
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (!list.length) return;
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((i) => (i + step + list.length) % list.length);
              } else if (e.key === "Enter" && list[active]) {
                e.preventDefault();
                choose(list[active]);
              }
            }}
            className="h-8 w-full rounded-md border border-field bg-card px-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          />
          <div role="group" aria-label={t("switcher.which")} className="flex gap-1 px-0.5 pt-1">
            {(
              [
                ["open", "switcher.chats"],
                ["archived", "switcher.archivedTab"],
              ] as const
            ).map(([v, labelKey]) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={cn(
                  "h-6 rounded-md px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring",
                  view === v
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>
          <ul
            id={listId}
            role="listbox"
            aria-label={view === "archived" ? t("switcher.archived") : t("switcher.chats")}
            className="max-h-72 overflow-y-auto"
          >
            {list.map((c, i) => (
              <li
                key={c.id}
                id={optionId(c.id)}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(c)}
                className={cn(
                  "flex h-8 cursor-default items-center gap-2 rounded-md px-2",
                  i === active && "bg-accent",
                )}
              >
                {c.id === chatId ? (
                  <CheckIcon aria-hidden="true" className="size-4 shrink-0 text-primary" />
                ) : (
                  <span aria-hidden="true" className="size-4 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                {c.id === chatId && <span className="sr-only">{t("switcher.open")}</span>}
              </li>
            ))}
            {list.length === 0 && (
              <li role="presentation" className="px-2 py-1.5 text-xs text-muted-foreground">
                {found.pending && !found.failed
                  ? t("common:loading")
                  : q
                    ? t("switcher.noMatch")
                    : view === "archived"
                      ? t("switcher.noArchived")
                      : t("switcher.none")}
              </li>
            )}
            {/* Inside the box that scrolls, so reaching its end reads the next page. */}
            {found.hasMore && (
              <li role="presentation">
                <LoadMore hasMore loading={found.loadingMore} onMore={found.more} />
              </li>
            )}
          </ul>
          <div className="border-t pt-1">
            <button
              type="button"
              onClick={() => {
                onNew();
                setOpen(false);
              }}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
            >
              <PlusIcon aria-hidden="true" className="size-4" /> {t("switcher.newChat")}
            </button>
          </div>
        </div>
      </Dropdown>
      {current && (
        <ActionHint label={current.favorite ? t("switcher.unfavorite") : t("switcher.favorite")}>
          <Button
            variant={current.favorite ? "link" : "ghost"}
            size="icon-sm"
            aria-pressed={!!current.favorite}
            aria-label={current.favorite ? t("switcher.unfavorite") : t("switcher.favorite")}

            onClick={() => onUpdate(current, { favorite: !current.favorite })}
            className="shrink-0"
          >
            <StarIcon
              aria-hidden="true"
              weight={current.favorite ? "fill" : "regular"}
              className="size-4"
            />
          </Button>
        </ActionHint>
      )}
      {current && (
        <Menu
          asChild
          hover={false}
          title=""
          floatingClassName="w-44"
          label={
            <ActionHint label={t("switcher.actionsFor", { title: current.title })}>
              <button
                type="button"
                aria-label={t("switcher.actionsFor", { title: current.title })}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-open:bg-muted data-open:text-foreground"
              >
                <DotsThreeIcon aria-hidden="true" className="size-4" />
              </button>
            </ActionHint>
          }
        >
          <MenuItem title={t("switcher.rename")} onClick={() => setRenaming(true)}>
            <PencilSimpleIcon /> {t("switcher.rename")}
          </MenuItem>
          <MenuItem
            title={t("switcher.archive")}
            onClick={() => onUpdate(current, { archived: true })}
          >
            <ArchiveIcon /> {t("switcher.archive")}
          </MenuItem>
          <MenuItem title={t("switcher.move")} onClick={() => onMove(current)}>
            <ArrowsLeftRightIcon /> {t("switcher.move")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            title={t("common:delete")}
            className={MENU_DANGER}
            onClick={() => onDelete(current)}
          >
            <TrashIcon /> {t("common:delete")}
          </MenuItem>
        </Menu>
      )}
    </div>
  );
}

import {
  DotsThreeIcon,
  GearSixIcon,
  PlusIcon,
  PushPinIcon,
  RobotIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { ActionHint } from "@/components/action-hint";
import { BotAvatar } from "@/components/bot-avatar";
import { BotStatusDot } from "@/components/bot-status";
import { LoadMore } from "@/components/load-more";
import { Button, Input, MENU_DANGER, Menu, MenuItem, MenuSeparator } from "@/components/ui";
import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { toast } from "@/lib/notify";
import { removeBot } from "../chat/bot-cache";
import { errorMessage, type Bot } from "../chat/chat-client";
import { confirmDeleteBot } from "../chat/delete-bot";
import { useSidebarPins } from "../chat/sidebar-pin-actions";
import { useSidebarData } from "../chat/sidebar-data";
import { useSidebarNavigation } from "../chat/sidebar";
import { botQueries, useBots } from "../chat/use-bots";
import { useDebounced } from "../search/use-debounced";
import { Empty, Loading } from "../shared/ui";
import { filterBots, type BotsSearch } from "./bots-search";

/** Asks first, then deletes the bot and takes it out of the loaded lists. Its chats stay. */
async function deleteBot(bot: Bot, qc: QueryClient) {
  if (await confirmDeleteBot(bot)) removeBot(qc, bot.id);
}

function BotMenu({ bot, onDelete }: { bot: Bot; onDelete: (bot: Bot) => void }) {
  const { t } = useTranslation(["bots", "common"]);
  const navigate = useNavigate();
  const actions = t("card.actions", { name: bot.name });
  return (
    <Menu
      asChild
      hover={false}
      title=""
      floatingClassName="w-44"
      label={
        <ActionHint label={actions}>
          <button
            type="button"
            aria-label={actions}
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-open:text-foreground"
          >
            <DotsThreeIcon aria-hidden="true" className="size-5" />
          </button>
        </ActionHint>
      }
    >
      <MenuItem
        title={t("common:edit")}
        onClick={() => void navigate({ to: "/bots/$botId/settings", params: { botId: bot.id } })}
      >
        <GearSixIcon />
        {t("common:edit")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem title={t("common:delete")} className={MENU_DANGER} onClick={() => onDelete(bot)}>
        <TrashIcon />
        {t("common:delete")}
      </MenuItem>
    </Menu>
  );
}

/** Pins the bot to the top of the sidebar. Everyone can: it only changes what this person sees. The chief is always first. */
function PinButton({
  bot,
  pinned,
  onPin,
}: {
  bot: Bot;
  pinned: boolean;
  onPin: (bot: Bot, on: boolean) => void;
}) {
  const { t } = useTranslation(["bots"]);
  const label = t(pinned ? "card.unpin" : "card.pin", { name: bot.name });
  return (
    <ActionHint label={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pinned}
        onClick={() => onPin(bot, !pinned)}
        className="relative z-10 flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:text-primary"
      >
        <PushPinIcon aria-hidden="true" weight={pinned ? "fill" : "regular"} className="size-4" />
      </button>
    </ActionHint>
  );
}

function BotCard({
  bot,
  hasChat,
  pinned,
  onOpen,
  onNewChat,
  onPin,
  onDelete,
}: {
  bot: Bot;
  hasChat: boolean;
  pinned: boolean;
  onOpen: (id: string) => void;
  onNewChat: (id: string) => void;
  onPin: (bot: Bot, on: boolean) => void;
  onDelete: (bot: Bot) => void;
}) {
  const { t } = useTranslation(["bots"]);
  // A bot someone else owns and has not finished setting up cannot take chats yet.
  const blocked = !bot.canEdit && !bot.onboarded;
  const role = shownBotRole(bot);
  const description = bot.description?.trim() ?? "";
  return (
    <li
      className={`relative flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4 text-sm transition-colors has-[button[data-open]:focus-visible]:outline-2 has-[button[data-open]:focus-visible]:outline-ring ${blocked ? "" : "hover:bg-muted/40"}`}
    >
      <div className="flex items-start gap-3">
        <BotAvatar
          bot={bot}
          size={44}
          badge={<BotStatusDot botId={bot.id} className="border-card" />}
        />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-medium">
            {/* The name is the card's one way in: its pseudo-element covers the whole card, and the pin, the menu and New chat sit above it. */}
            <button
              type="button"
              data-open=""
              disabled={blocked}
              onClick={() => onOpen(bot.id)}
              className="max-w-full truncate text-left outline-none after:absolute after:inset-0 after:content-[''] disabled:cursor-not-allowed"
            >
              {bot.name}
              <span className="sr-only">
                , {hasChat ? t("card.goToChat") : t("card.startChatting")}
              </span>
            </button>
          </h2>
          {description !== role && <p className="truncate text-xs text-muted-foreground">{role}</p>}
        </div>
        {bot.kind !== "chief" && <PinButton bot={bot} pinned={pinned} onPin={onPin} />}
        {bot.canEdit && (
          <div className="relative z-10">
            <BotMenu bot={bot} onDelete={onDelete} />
          </div>
        )}
      </div>
      {/* When the owner wrote only a description it is also the role line: it shows once, here, where two lines fit. */}
      <p className="line-clamp-2 text-pretty text-muted-foreground">
        {description || t("card.noDescription")}
      </p>
      <div className="mt-auto flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          className="relative z-10"
          disabled={blocked}
          onClick={() => onNewChat(bot.id)}
        >
          <PlusIcon aria-hidden="true" className="size-4" />
          {t("card.newChat")}
        </Button>
      </div>
    </li>
  );
}

/** The bots the person can use, as a grid that loads more as it goes. Each card goes to the bot's latest chat or starts a new one, and its menu edits or deletes the bot. */
export function BotsPage({
  search,
  onSearch,
}: {
  search: BotsSearch;
  onSearch: (next: BotsSearch, opts?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation(["bots"]);
  const navigate = useNavigate();
  const { botChats } = useSidebarData();
  const { toBot, toDraft } = useSidebarNavigation();
  const { pinned, setPinned } = useSidebarPins();
  const qc = useQueryClient();
  // The server searches every bot; the words of the address are asked for once they stop changing.
  const q = useDebounced(search.q, 200);
  const list = useBots([], q ? { q, search: "card" } : undefined);
  const counts = useQuery(botQueries.summary(search.q ? q : "")).data;
  useEffect(() => {
    if (list.error) toast.error(errorMessage(list.error), { id: "bots-load" });
  }, [list.error]);
  // What is loaded narrows at once, while the server's answer for the new words is on its way.
  const shown = filterBots(list.bots, search.q);
  const waiting = !list.listed || list.stale || q !== search.q;
  return (
    <PageFrame>
      <PageHeader
        icon={RobotIcon}
        title={t("page.title")}
        lede={t("page.lede")}
        actions={
          <Button size="sm" onClick={() => void navigate({ to: "/bots/new" })}>
            <PlusIcon aria-hidden="true" className="size-4" />
            {t("newBot")}
          </Button>
        }
      />
      {(list.bots.length > 0 || search.q) && (
        <div className="flex flex-wrap items-center gap-3 pb-2">
          <Input
            type="search"
            title={t("page.find")}
            hiddenLabel
            placeholder={t("page.findPlaceholder")}
            required={false}
            container="min-w-48 flex-1 sm:max-w-sm"
            value={search.q ?? ""}
            onChange={(e) =>
              onSearch(e.target.value.trim() ? { q: e.target.value } : {}, { replace: true })
            }
          />
          <p aria-live="polite" className="text-sm text-muted-foreground tabular-nums">
            {!counts || (search.q && q !== search.q)
              ? ""
              : search.q
                ? t("page.shownOf", { shown: counts.matching, count: counts.total })
                : t("page.total", { count: counts.total })}
          </p>
          {search.q && (
            <Button size="sm" variant="ghost" onClick={() => onSearch({}, { replace: true })}>
              {t("page.clear")}
            </Button>
          )}
        </div>
      )}
      {shown.length ? (
        <>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((b) => (
              <BotCard
                key={b.id}
                bot={b}
                hasChat={Object.hasOwn(botChats, b.id)}
                pinned={pinned.has(b.id)}
                onPin={(bot, on) => setPinned(bot.id, on)}
                onOpen={toBot}
                onNewChat={toDraft}
                onDelete={(bot) => void deleteBot(bot, qc)}
              />
            ))}
          </ul>
          <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onMore={list.more} />
        </>
      ) : waiting && !list.error ? (
        <Loading />
      ) : search.q ? (
        <Empty>{t("page.noMatch", { query: search.q })}</Empty>
      ) : (
        <Empty>{t("page.empty")}</Empty>
      )}
    </PageFrame>
  );
}

import { useNavigate } from "@tanstack/react-router";
import {
  CircleNotchIcon,
  DotsThreeIcon,
  GearSixIcon,
  PlusIcon,
  PushPinIcon,
  PushPinSlashIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { Reorder } from "motion/react";
import { useState } from "react";

import { cn } from "@zetta/ui/lib/utils";
import { BotAvatar } from "@/components/bot-avatar";
import { BotStatusDot } from "@/components/bot-status";
import {
  conversationRow,
  conversationRowCurrent,
  conversationRowIdle,
} from "@/components/sidebar-styles";
import { MENU_DANGER, Menu, MenuItem, MenuSeparator } from "@/components/ui";
import { useBotAttention, type BotAttention } from "../attention/summary";
import { useBotStatus } from "../bots/status";
import { usePreferences } from "../preferences/preferences";
import { relativeTime } from "../shared/relative-time";

import { moveInGroup, placeGroup } from "./bot-order";
import type { Bot, Conversation } from "./chat-client";
import { canDeleteBot, confirmDeleteBot } from "./delete-bot";
import { askingChat, botNeed, chatToOpen, NeedBadge } from "./bot-need";
import { previewLine } from "./preview";
import { listSidebarBots } from "./sidebar-bot-list";
import { useSidebarData } from "./sidebar-data";
import { useSidebarPins } from "./sidebar-pin-actions";
import { Hint } from "./sidebar-parts";
import { MoveMenuItems, SortableRow, type RowPlace } from "./sortable-row";

function BotMenuItems({
  bot,
  pinned,
  onPin,
  onDelete,
  place,
}: {
  bot: Bot;
  pinned: boolean;
  onPin: (id: string, on: boolean) => void;
  onDelete: (bot: Bot) => void;
  place: RowPlace | undefined;
}) {
  const navigate = useNavigate();
  return (
    <>
      {place && <MoveMenuItems place={place} />}
      {bot.canEdit && (
        <MenuItem
          title="Settings"
          onClick={() => void navigate({ to: "/bots/$botId/settings", params: { botId: bot.id } })}
        >
          <GearSixIcon />
          Settings
        </MenuItem>
      )}
      {bot.kind !== "chief" && (
        <MenuItem title={pinned ? "Unpin" : "Pin to top"} onClick={() => onPin(bot.id, !pinned)}>
          {pinned ? <PushPinSlashIcon /> : <PushPinIcon />}
          {pinned ? "Unpin" : "Pin to top"}
        </MenuItem>
      )}
      {canDeleteBot(bot) && (
        <>
          <MenuSeparator />
          <MenuItem title="Delete bot" className={MENU_DANGER} onClick={() => onDelete(bot)}>
            <TrashIcon />
            Delete bot
          </MenuItem>
        </>
      )}
    </>
  );
}

/**
 * The second line of a bot's row: what it is doing now while it works, else the last message of the chat the row opens, else why it
 * has none.
 */
function BotLine({ bot, chat }: { bot: Bot; chat: Conversation | undefined }) {
  const status = useBotStatus(bot.id);
  const working = status?.status === "working" || status?.status === "planning";
  const setup = bot.canEdit && !bot.onboarded;
  const text = working
    ? (status.task?.title ?? (status.status === "planning" ? "Planning…" : "Working…"))
    : setup
      ? "Finish setup"
      : previewLine(chat?.preview) || chat?.title || "No messages yet";
  return (
    <>
      {working && (
        <CircleNotchIcon
          role="img"
          aria-label="Working"
          className="size-3 shrink-0 text-muted-foreground motion-safe:animate-spin"
        />
      )}
      <span className="min-w-0 flex-1 truncate text-[0.8125rem] leading-5 text-muted-foreground">
        {text}
      </span>
    </>
  );
}

/** Shown on the avatar only when something is wrong: a working bot says so on its second line, and an available one needs no mark. */
function TroubleDot({ botId }: { botId: string }) {
  const status = useBotStatus(botId)?.status;
  if (status !== "error" && status !== "offline" && status !== "pending") return null;
  return <BotStatusDot botId={botId} />;
}

/**
 * One bot as a conversation: picture, name, when, and what happened last. Clicking opens its chat; "New chat" and the actions show on
 * hover and on keyboard focus (never on touch screens, which have no hover). Rule: owners see their own unready bots with a setup
 * note and can still open them to finish setup; nobody else can chat with an unready team bot.
 */
function BotRow({
  bot,
  place,
  chat,
  current,
  attention,
  asking,
  onOpen,
  onNewChat,
  pinned,
  onPin,
  onDelete,
}: {
  bot: Bot;
  /** Its place in a list the person can reorder; left out for the chief and while a search narrows the list. */
  place?: RowPlace | undefined;
  /** The chat the row opens; undefined when the bot has none yet. */
  chat: Conversation | undefined;
  current: boolean;
  attention: BotAttention | undefined;
  /** The chat of this bot that waits for the person's answer. */
  asking: Conversation | undefined;
  onOpen: (id: string) => void;
  onNewChat: (id: string) => void;
  /** Pinned bots sit at the top of the list. */
  pinned: boolean;
  onPin: (id: string, on: boolean) => void;
  /** Deletes the bot for good, after asking. */
  onDelete: (bot: Bot) => void;
}) {
  const need = botNeed(useBotStatus(bot.id), attention?.open ?? 0, asking);
  const blocked = !bot.canEdit && !bot.onboarded;
  const setup = bot.canEdit && !bot.onboarded;
  const tag =
    bot.kind === "chief" ? (
      <span className="sr-only"> (your chief)</span>
    ) : bot.visibility === "private" ? (
      <span className="sr-only"> (private)</span>
    ) : null;
  return (
    <div className="group/bot relative">
      <button
        type="button"
        data-chat-row
        aria-current={current ? "page" : undefined}
        aria-disabled={blocked || undefined}
        title={
          blocked
            ? "Its owner has to finish setting this bot up before you can chat with it."
            : setup
              ? "Not ready yet: finish setup"
              : undefined
        }
        onClick={() => {
          if (!blocked) onOpen(bot.id);
        }}
        className={cn(
          conversationRow,
          current ? conversationRowCurrent : conversationRowIdle,
          blocked && "cursor-not-allowed opacity-50",
        )}
      >
        <BotAvatar bot={bot} size={38} badge={<TroubleDot botId={bot.id} />} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm leading-5",
                need && need.kind !== "failed" ? "font-semibold" : "font-medium",
              )}
            >
              {bot.name}
              {tag}
            </span>
            {chat && (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums transition-opacity duration-150 group-focus-within/bot:opacity-0 group-hover/bot:opacity-0 pointer-coarse:group-focus-within/bot:opacity-100 pointer-coarse:group-hover/bot:opacity-100 motion-reduce:transition-none">
                {relativeTime(chat.updatedAt)}
              </span>
            )}
          </span>
          <span className="flex items-center gap-1.5">
            <BotLine bot={bot} chat={chat} />
            {need && <NeedBadge need={need} size="row" />}
          </span>
        </span>
      </button>
      <span
        data-no-drag
        className={cn(
          "absolute top-1.5 right-1.5 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-focus-within/bot:opacity-100 group-hover/bot:opacity-100 motion-reduce:transition-none",
          "pointer-coarse:hidden",
        )}
      >
        <Hint title="New chat" description={`Start a new conversation with ${bot.name}.`}>
          <button
            type="button"
            disabled={blocked}
            aria-label={`New chat with ${bot.name}`}
            onClick={() => onNewChat(bot.id)}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-sidebar hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
          </button>
        </Hint>
        {(bot.canEdit || bot.kind !== "chief" || canDeleteBot(bot)) && (
          <Menu
            asChild
            hover={false}
            title=""
            floatingClassName="w-56"
            label={
              <Hint
                title="Bot actions"
                description="Move this bot, open its settings, pin it to the top or delete it."
              >
                <button
                  type="button"
                  aria-label={`Actions for ${bot.name}`}
                  className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-sidebar hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-open:text-foreground"
                >
                  <DotsThreeIcon aria-hidden="true" className="size-4" />
                </button>
              </Hint>
            }
          >
            <BotMenuItems
              bot={bot}
              pinned={pinned}
              onPin={onPin}
              onDelete={onDelete}
              place={place}
            />
          </Menu>
        )}
      </span>
    </div>
  );
}

type BotRowProps = Parameters<typeof BotRow>[0];

/**
 * A run of bots the person can put in order among themselves: dragged, or moved by keyboard or menu. `onSave` gets the new order of
 * this run; `onMoved` says a move in words, for a screen reader. Without `onSave` (the chief, a search) the run is fixed.
 */
function BotGroup({
  label,
  bots,
  rowProps,
  onSave,
  onMoved,
}: {
  label: string;
  bots: Bot[];
  rowProps: (bot: Bot) => BotRowProps;
  onSave?: ((ids: string[]) => void) | undefined;
  onMoved: (said: string) => void;
}) {
  const ids = bots.map((b) => b.id);
  if (!onSave || bots.length < 2)
    return (
      <ul aria-label={label} className="space-y-px">
        {bots.map((b) => (
          <li key={b.id}>
            <BotRow {...rowProps(b)} />
          </li>
        ))}
      </ul>
    );
  const move = (bot: Bot, delta: -1 | 1) => {
    const moved = moveInGroup(ids, bot.id, delta);
    if (!moved) return;
    onSave(moved.group);
    onMoved(`${bot.name} moved to position ${moved.position} of ${ids.length}`);
  };
  return (
    <Reorder.Group
      as="ul"
      axis="y"
      aria-label={label}
      values={ids}
      onReorder={onSave}
      className="space-y-px"
    >
      {bots.map((b, at) => (
        <SortableRow key={b.id} value={b.id} onMove={(delta) => move(b, delta)}>
          <BotRow
            {...rowProps(b)}
            place={{ at, count: ids.length, onMove: (delta) => move(b, delta) }}
          />
        </SortableRow>
      ))}
    </Reorder.Group>
  );
}

/**
 * The sidebar's bots, all of them: the chief, the pinned ones, then the ones placed by hand and the latest active. The pinned bots and
 * the others are each reordered among themselves; the chief stays first. Chats are not listed here: the chat header switches between a
 * bot's chats. `query` narrows the list to the names that match.
 */
export function SidebarBots({
  query,
  botId,
  onBot,
  onNewChat,
}: {
  query: string;
  botId: string | undefined;
  onBot: (id: string) => void;
  onNewChat: (id: string) => void;
}) {
  const { bots, setBots, chats, chatsLoaded } = useSidebarData();
  const navigate = useNavigate();
  const { preferences, set } = usePreferences();
  const { pinned, setPinned } = useSidebarPins();
  const [announcement, setAnnouncement] = useState("");
  const attention = useBotAttention();
  const shown = listSidebarBots(bots, chats, {
    order: preferences.botOrder,
    pinned: preferences.sidebarBots,
    query,
  });
  const loading = !chatsLoaded && bots.length === 0;
  const chief = shown.filter((b) => b.kind === "chief");
  const pins = shown.filter((b) => b.kind !== "chief" && pinned.has(b.id));
  const others = shown.filter((b) => b.kind !== "chief" && !pinned.has(b.id));
  const remove = (bot: Bot) =>
    void confirmDeleteBot(bot).then((gone) => {
      if (!gone) return;
      setBots((list) => list.filter((x) => x.id !== bot.id));
      // The open chat belonged to this bot: leave it instead of showing a bot that no longer exists.
      if (bot.id === botId)
        void navigate({ to: "/chat/{-$chatId}", params: { chatId: undefined }, search: {} });
    });
  const rowProps = (b: Bot): BotRowProps => ({
    bot: b,
    // The same chat `toBot` opens, so the line is about what the click shows.
    chat: chatToOpen(chats, b.id),
    asking: askingChat(chats, b.id),
    current: b.id === botId,
    attention: attention.get(b.id),
    onOpen: onBot,
    onNewChat,
    pinned: pinned.has(b.id),
    onPin: setPinned,
    onDelete: remove,
  });
  // A search lists a part of the bots, so a move would place the wrong neighbours: it waits for the full list.
  const whole = !query;
  return (
    <section aria-label="Bots">
      {loading && (
        <ul role="status" aria-label="Loading bots" className="space-y-1">
          {[0, 1, 2].map((i) => (
            <li
              key={i}
              className="h-14.5 animate-pulse rounded-xl bg-sidebar-accent motion-reduce:animate-none"
            />
          ))}
        </ul>
      )}
      <BotGroup label="Chief" bots={chief} rowProps={rowProps} onMoved={setAnnouncement} />
      <BotGroup
        label="Pinned bots"
        bots={pins}
        rowProps={rowProps}
        onSave={whole ? (ids) => set({ sidebarBots: ids }) : undefined}
        onMoved={setAnnouncement}
      />
      {pins.length > 0 && others.length > 0 && (
        <div aria-hidden="true" className="mx-2.5 my-1 h-px bg-sidebar-border" />
      )}
      <BotGroup
        label="Bots"
        bots={others}
        rowProps={rowProps}
        onSave={
          whole ? (ids) => set({ botOrder: placeGroup(preferences.botOrder, ids) }) : undefined
        }
        onMoved={setAnnouncement}
      />
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}

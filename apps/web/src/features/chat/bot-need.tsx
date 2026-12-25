import {
  ChatCircleDotsIcon,
  HandIcon,
  PlugsIcon,
  WarningOctagonIcon,
  type Icon,
} from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { cn } from "@zetta/ui/lib/utils";

import { useTranslation } from "@/i18n";
import { queryClient } from "@/lib/query-client";

import { useBotAttention } from "../attention/summary";
import { useBotStatus } from "../bots/status";
import { askToSignIn } from "../engine-accounts/sign-in-prompt";
import { changeChat, mapBotChats } from "./chat-cache";
import type { BotChatMap, BotStatusEntry, Conversation } from "./chat-client";

export type BotNeed =
  | { kind: "disconnected" }
  | { kind: "needs"; count: number }
  | { kind: "failed"; reason: string }
  | { kind: "turn"; chatId: string };

/** The first chat of this bot, in list order, that ends in a question the person has not answered. */
export const askingChat = (botChats: BotChatMap, botId: string) => botChats[botId]?.asking;

/** The chat a click on the bot opens: the one waiting for an answer, else the latest. */
export const chatToOpen = (botChats: BotChatMap, botId: string) =>
  askingChat(botChats, botId) ?? botChats[botId]?.latest;

export function botNeed(
  status: BotStatusEntry | undefined,
  decisions: number,
  asking: Conversation | undefined,
): BotNeed | undefined {
  // First: nothing else the bot waits for can go on before its engine is signed in.
  if (status?.signIn) return { kind: "disconnected" };
  if (decisions > 0 || status?.status === "pending") return { kind: "needs", count: decisions };
  if (status?.status === "error") return { kind: "failed", reason: status.reason };
  return asking ? { kind: "turn", chatId: asking.id } : undefined;
}

export function useBotNeed(botId: string | undefined, botChats: BotChatMap) {
  const status = useBotStatus(botId);
  const attention = useBotAttention();
  if (!botId) return undefined;
  return botNeed(status, attention.get(botId)?.open ?? 0, askingChat(botChats, botId));
}

/** The person just wrote in this chat: its question is answered now, not when the list is next read. */
export function markAnswered(conversationId: string) {
  changeChat(queryClient, conversationId, (c) =>
    c.preview?.asks ? { ...c, preview: { ...c.preview, asks: undefined } } : c,
  );
  mapBotChats(queryClient, (entry) =>
    entry.asking?.id === conversationId ? { ...entry, asking: undefined } : entry,
  );
}

// Amber means "a person is needed" (DESIGN.md "The Attention Rule"): filled for a decision, outlined for a question. A failure is a tint.
const NEEDS = {
  disconnected: {
    labelKey: "need.disconnected",
    Icon: PlugsIcon,
    className: "border-transparent bg-destructive/10 text-destructive",
  },
  needs: {
    labelKey: "need.needs",
    Icon: HandIcon,
    className: "border-attention bg-attention text-attention-foreground",
  },
  failed: {
    labelKey: "need.failed",
    Icon: WarningOctagonIcon,
    className: "border-transparent bg-destructive/10 text-destructive",
  },
  turn: {
    labelKey: "need.turn",
    Icon: ChatCircleDotsIcon,
    className: "border-attention bg-attention/10 text-foreground",
  },
} as const satisfies Record<BotNeed["kind"], { labelKey: string; Icon: Icon; className: string }>;

/** The mark itself: a word, so color never carries the meaning alone. The header adds the icon; a sidebar row has no room for it. */
export function NeedBadge({ need, size }: { need: BotNeed; size: "row" | "header" }) {
  const { t } = useTranslation(["chat"]);
  const { labelKey, Icon, className } = NEEDS[need.kind];
  const count = need.kind === "needs" ? need.count : 0;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-sm border text-xs font-medium whitespace-nowrap leading-1 py-0.5",
        size === "header" ? "px-2" : "px-1",
        className,
      )}
    >
      {size === "header" && <Icon aria-hidden="true" className="size-3.5" weight="bold" />}
      {t(labelKey)}
      {count > 0 && (
        <>
          <span aria-hidden="true" className="tabular-nums">
            {count}
          </span>
          <span className="sr-only">{t("need.open", { count })}</span>
        </>
      )}
    </span>
  );
}

const LINK = "shrink-0 rounded-sm focus-visible:outline-2 focus-visible:outline-ring";

export function HeaderNeed({
  botId,
  open,
  botChats,
}: {
  botId: string;
  open: Conversation | undefined;
  botChats: BotChatMap;
}) {
  const need = useBotNeed(botId, botChats);
  if (!need) return null;
  const badge = <NeedBadge need={need} size="header" />;
  if (need.kind === "disconnected")
    return (
      <button type="button" onClick={() => askToSignIn(botId)} className={LINK}>
        {badge}
      </button>
    );
  if (need.kind === "needs")
    return (
      <Link to="/catch-up" className={LINK}>
        {badge}
      </Link>
    );
  if (need.kind === "failed") return <span title={need.reason}>{badge}</span>;
  if (open?.preview?.asks) return badge;
  return (
    <Link to="/chat/{-$chatId}" params={{ chatId: need.chatId }} className={LINK}>
      {badge}
    </Link>
  );
}

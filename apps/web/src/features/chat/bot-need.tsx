import { ChatCircleDotsIcon, HandIcon, WarningOctagonIcon, type Icon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { cn } from "@zetta/ui/lib/utils";

import { queryClient } from "@/lib/query-client";

import { useBotAttention } from "../attention/summary";
import { useBotStatus } from "../bots/status";
import type { BotStatusEntry, Conversation } from "./chat-client";
import { chatQueries } from "./chat-queries";

/**
 * Why a bot waits for the person, loudest first: a decision (`needs`), a run that failed (`failed`), or a question in one of its
 * chats (`turn`, see `zetta:ask`).
 */
export type BotNeed =
  | { kind: "needs"; count: number }
  | { kind: "failed"; reason: string }
  | { kind: "turn"; chatId: string };

/** The newest chat of this bot that ends in a question the person has not answered. */
export const askingChat = (chats: Conversation[], botId: string) =>
  chats.find((c) => c.botId === botId && c.preview?.asks);

/** The chat a click on the bot opens: the one waiting for an answer, else the latest. */
export const chatToOpen = (chats: Conversation[], botId: string) =>
  askingChat(chats, botId) ?? chats.find((c) => c.botId === botId);

export function botNeed(
  status: BotStatusEntry | undefined,
  decisions: number,
  asking: Conversation | undefined,
): BotNeed | undefined {
  if (decisions > 0 || status?.status === "pending") return { kind: "needs", count: decisions };
  if (status?.status === "error") return { kind: "failed", reason: status.reason };
  return asking ? { kind: "turn", chatId: asking.id } : undefined;
}

export function useBotNeed(botId: string | undefined, chats: Conversation[]) {
  const status = useBotStatus(botId);
  const attention = useBotAttention();
  if (!botId) return undefined;
  return botNeed(status, attention.get(botId)?.open ?? 0, askingChat(chats, botId));
}

/** The person just wrote in this chat: its question is answered now, not when the list is next read. */
export function markAnswered(conversationId: string) {
  queryClient.setQueryData<Conversation[]>(chatQueries.conversations().queryKey, (list) =>
    list?.map((c) =>
      c.id === conversationId && c.preview?.asks
        ? { ...c, preview: { ...c.preview, asks: undefined } }
        : c,
    ),
  );
}

// Amber means "a person is needed" (DESIGN.md "The Attention Rule"): filled for a decision, outlined for a question. A failure is a tint.
const NEEDS: Record<BotNeed["kind"], { label: string; Icon: Icon; className: string }> = {
  needs: {
    label: "Needs you",
    Icon: HandIcon,
    className: "border-attention bg-attention text-attention-foreground",
  },
  failed: {
    label: "Failed",
    Icon: WarningOctagonIcon,
    className: "border-transparent bg-destructive/10 text-destructive",
  },
  turn: {
    label: "Your turn",
    Icon: ChatCircleDotsIcon,
    className: "border-attention bg-attention/10 text-foreground",
  },
};

/** The mark itself: a word, so color never carries the meaning alone. The header adds the icon; a sidebar row has no room for it. */
export function NeedBadge({ need, size }: { need: BotNeed; size: "row" | "header" }) {
  const { label, Icon, className } = NEEDS[need.kind];
  const count = need.kind === "needs" ? need.count : 0;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-sm border text-xs font-medium whitespace-nowrap",
        size === "header" ? "px-2 leading-5" : "px-1 leading-4",
        className,
      )}
    >
      {size === "header" && <Icon aria-hidden="true" className="size-3.5" weight="bold" />}
      {label}
      {count > 0 && (
        <>
          <span aria-hidden="true" className="tabular-nums">
            {count}
          </span>
          <span className="sr-only">, {count} open</span>
        </>
      )}
    </span>
  );
}

const LINK = "shrink-0 rounded-sm focus-visible:outline-2 focus-visible:outline-ring";

/** The chat header's mark, as a way there: a decision opens Inbox, a question in another chat opens that chat. */
export function HeaderNeed({
  botId,
  chatId,
  chats,
}: {
  botId: string;
  chatId: string | undefined;
  chats: Conversation[];
}) {
  const need = useBotNeed(botId, chats);
  if (!need) return null;
  const badge = <NeedBadge need={need} size="header" />;
  if (need.kind === "needs")
    return (
      <Link to="/catch-up" className={LINK}>
        {badge}
      </Link>
    );
  if (need.kind === "failed") return <span title={need.reason}>{badge}</span>;
  // The open chat is the one asking: the question is already on screen.
  if (chats.find((c) => c.id === chatId)?.preview?.asks) return badge;
  return (
    <Link to="/chat/{-$chatId}" params={{ chatId: need.chatId }} className={LINK}>
      {badge}
    </Link>
  );
}

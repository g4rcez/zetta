import { Input, Modal } from "@/components/ui";
import { BotIdentity } from "@/components/bot-identity";
import { LoadMore } from "@/components/load-more";
import { useTranslation } from "@/i18n";
import type { Conversation } from "./chat-client";
import { useBotPicker } from "./use-bots";

/**
 * Picks the bot a chat moves to. The chat keeps its messages; the bot picked answers from the next message on, with its own
 * instructions, tools and memory. The list is every bot the person can use but the one the chat is with now.
 */
export function MoveChatModal({
  chat,
  onMove,
  onClose,
}: {
  chat: Conversation | undefined;
  onMove: (chat: Conversation, botId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["chat"]);
  const picker = useBotPicker({ order: "recent" }, [], { enabled: !!chat });
  const bots = picker.bots.filter((b) => b.id !== chat?.botId);
  return (
    <Modal
      open={!!chat}
      onChange={(open: boolean) => {
        if (!open) onClose();
      }}
      title={t("move.title")}
      ariaDescription={t("move.description")}
      overlayClickClose
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-muted-foreground">{t("move.description")}</p>
        {(picker.long || picker.q) && (
          <Input
            id="move-chat-search"
            type="search"
            title={t("move.search")}
            placeholder={t("move.searchPlaceholder")}
            value={picker.q}
            onChange={(e) => picker.setQ(e.target.value)}
          />
        )}
        <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto">
          {bots.map((b) => (
            <li key={b.id}>
              <button
                type="button"
                className="w-full rounded-md px-2 py-1.5 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => {
                  if (chat) onMove(chat, b.id);
                  onClose();
                }}
              >
                <BotIdentity bot={b} sub={b.role || undefined} />
              </button>
            </li>
          ))}
          <LoadMore
            as="li"
            hasMore={!!picker.hasMore}
            loading={picker.loadingMore}
            onMore={picker.more}
          />
        </ul>
        {picker.listed && !bots.length && <p className="text-muted-foreground">{t("move.none")}</p>}
      </div>
    </Modal>
  );
}

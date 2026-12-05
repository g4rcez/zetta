import { Modal } from "@/components/ui";
import { t } from "@/i18n";
import { toast } from "@/lib/notify";
import { chatClient, errorMessage, type Bot } from "./chat-client";

/** The bots a person may delete: their own specialists. The chief is the account's assistant and stays. */
export const canDeleteBot = (bot: Pick<Bot, "kind" | "canEdit">) =>
  bot.kind === "specialist" && bot.canEdit;

/**
 * Asks first, then deletes the bot and says so. Returns true when the bot is gone, so the caller can take it out of its own lists. Its
 * chats stay. Shared by the sidebar menu and the Bots page, so both ask the same question.
 */
export async function confirmDeleteBot(bot: Pick<Bot, "id" | "name">): Promise<boolean> {
  const confirmed = await Modal.confirm<boolean>({
    title: t("chat:deleteBot.title", { name: bot.name }),
    description: t("chat:deleteBot.description"),
    confirm: { text: t("chat:deleteBot.confirm"), theme: "danger" },
  });
  if (!confirmed) return false;
  try {
    await chatClient.deleteBot(bot.id);
    toast.success(t("chat:deleteBot.done", { name: bot.name }));
    return true;
  } catch (e) {
    toast.error(errorMessage(e));
    return false;
  }
}

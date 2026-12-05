import { t } from "@/i18n";

/** The last message of a chat or room, as the server sends it for a list (plain text, already shortened). */
export type MessagePreview = {
  role: "user" | "assistant";
  /** The bot that wrote an assistant message; null for the person's own. */
  botId: string | null;
  text: string;
  /** The chat ends in a bot's question that was not answered. */
  asks?: true | undefined;
};

/** The second line of a row. The person's own message says "You"; a room passes `author` to say which bot spoke. */
export function previewLine(preview: MessagePreview | null | undefined, author?: string) {
  if (!preview?.text) return "";
  if (preview.role === "user") return t("chat:preview.yours", { text: preview.text });
  return author ? `${author}: ${preview.text}` : preview.text;
}

import { registerBotSection } from "../chat/bot-sections";
import { createElement } from "react";
import { t } from "@/i18n";
import { BotCodeSection } from "./bot-code-section";

registerBotSection({
  id: "code",
  get title() {
    return t("code:access");
  },
  render: ({ bot, onBotChange }) => createElement(BotCodeSection, { bot, onBotChange }),
});

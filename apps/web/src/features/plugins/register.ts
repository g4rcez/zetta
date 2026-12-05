import { createElement } from "react";
import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { BotPluginsSection } from "./bot-plugins";

registerBotSection({
  id: "plugins",
  get title() {
    return t("plugins:bots.section");
  },
  render: ({ bot }) => createElement(BotPluginsSection, { botId: bot.id }),
});

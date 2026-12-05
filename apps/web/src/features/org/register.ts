import { createElement } from "react";

import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { BotOrgSection } from "./bot-org-section";

registerBotSection({
  id: "organization",
  get title() {
    return t("org:section.title");
  },
  render: ({ bot }) => createElement(BotOrgSection, { botId: bot.id }),
});

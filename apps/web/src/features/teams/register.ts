import { createElement } from "react";

import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { BotTeamsSection } from "./bot-teams-section";

registerBotSection({
  id: "teams",
  get title() {
    return t("teams:title");
  },
  render: ({ bot }) => createElement(BotTeamsSection, { botId: bot.id }),
});

import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { RaisingSection } from "./raising-section";

// "What is worth raising with you": the marks the person gave this bot's cards, in the Skills and learning tab (BOT_TABS in chat/bot-settings.tsx).
registerBotSection({
  id: "raising",
  get title() {
    return t("brief:raising.title");
  },
  render: ({ bot, bots }) => <RaisingSection bot={bot} bots={bots} />,
});

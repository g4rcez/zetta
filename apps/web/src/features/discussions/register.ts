import { registerBotSection } from "../chat/bot-sections";
import { createElement } from "react";
import { t } from "@/i18n";
import { BotPeersSection } from "./bot-peers-section";

registerBotSection({
  id: "peers",
  get title() {
    return t("discussions:peers.title");
  },
  render: ({ bot }) => createElement(BotPeersSection, { bot }),
});

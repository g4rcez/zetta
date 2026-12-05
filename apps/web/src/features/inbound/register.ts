import { registerBotSection } from "../chat/bot-sections";
import { createElement } from "react";
import { t } from "@/i18n";
import { BotInboundSection } from "./bot-inbound-section";

registerBotSection({
  id: "inbound",
  get title() {
    return t("inbound:title");
  },
  render: ({ bot }) => createElement(BotInboundSection, { bot }),
});

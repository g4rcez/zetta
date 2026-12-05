import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { createElement } from "react";
import { BotAddressSection } from "./bot-address-section";

registerBotSection({
  id: "bot-address",
  get title() {
    return t("mail:address.sectionTitle");
  },
  render: ({ bot }) => createElement(BotAddressSection, { bot }),
});

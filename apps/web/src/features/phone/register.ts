import { createElement } from "react";
import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { BotPhoneSection } from "./bot-phone-section";

registerBotSection({
  id: "phone",
  get title() {
    return t("phone:section");
  },
  render: ({ bot }) => createElement(BotPhoneSection, { bot }),
});

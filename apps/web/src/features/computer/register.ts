import { registerBotSection } from "../chat/bot-sections";
import { createElement } from "react";
import { t } from "@/i18n";
import { BotComputerSection } from "./bot-computer-section";

registerBotSection({
  id: "computer",
  get title() {
    return t("computer:use");
  },
  render: ({ bot, onBotChange }) => createElement(BotComputerSection, { bot, onBotChange }),
});

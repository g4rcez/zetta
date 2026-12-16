import { registerBotSection } from "../chat/bot-sections";
import { createElement } from "react";
import { t } from "@/i18n";
import { BotComputerSection } from "./bot-computer-section";
import { ComputerCopiesSection } from "./computer-copies-section";

registerBotSection({
  id: "computer",
  get title() {
    return t("computer:use");
  },
  render: ({ bot, onBotChange }) => createElement(BotComputerSection, { bot, onBotChange }),
});

registerBotSection({
  id: "computer-copies",
  get title() {
    return t("computer:copies.title");
  },
  render: ({ bot }) => createElement(ComputerCopiesSection, { bot }),
});

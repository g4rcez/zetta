import { createElement } from "react";

import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { BotVoiceSection } from "./bot-voice-section";

registerBotSection({
  id: "voice",
  get title() {
    return t("voice:title");
  },
  render: ({ bot, onBotChange }) => createElement(BotVoiceSection, { bot, onBotChange }),
});

import { createElement } from "react";
import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { ClaudeSection } from "./claude-section";

registerBotSection({
  id: "claude",
  get title() {
    return t("claude:title");
  },
  render: ({ bot, notify }) => createElement(ClaudeSection, { bot, notify }),
});

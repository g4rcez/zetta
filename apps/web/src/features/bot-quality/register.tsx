import { t } from "@/i18n";
import { registerBotSection } from "../chat/bot-sections";
import { HistorySection, PerformanceSection, SavedTestsSection } from "./sections";

// The Quality tab of a bot's settings (see BOT_TABS in chat/bot-settings.tsx): history, saved tests and the numbers.
registerBotSection({
  id: "history",
  get title() {
    return t("botQuality:sections.history");
  },
  render: ({ bot, onBotChange, notify }) => (
    <HistorySection bot={bot} onBotChange={onBotChange} notify={notify} />
  ),
});
registerBotSection({
  id: "saved-tests",
  get title() {
    return t("botQuality:sections.savedTests");
  },
  render: ({ bot, onBotChange, notify }) => (
    <SavedTestsSection bot={bot} onBotChange={onBotChange} notify={notify} />
  ),
});
registerBotSection({
  id: "performance",
  get title() {
    return t("botQuality:sections.performance");
  },
  render: ({ bot, onBotChange, notify }) => (
    <PerformanceSection bot={bot} onBotChange={onBotChange} notify={notify} />
  ),
});

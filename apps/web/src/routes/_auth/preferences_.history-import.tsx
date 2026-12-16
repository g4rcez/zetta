import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { HistoryImportPage } from "@/features/history-import/history-import-page";

export const Route = createFileRoute("/_auth/preferences_/history-import")({
  head: () => ({ meta: [{ title: `${t("historyImport:page.title")} · zetta` }] }),
  component: HistoryImportPage,
});

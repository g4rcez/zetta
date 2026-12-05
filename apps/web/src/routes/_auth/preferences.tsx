import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { PreferencesPage } from "@/features/preferences/preferences-page";

export const Route = createFileRoute("/_auth/preferences")({
  head: () => ({ meta: [{ title: `${t("shell:titles.preferences")} · zetta` }] }),
  component: PreferencesPage,
});

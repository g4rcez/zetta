import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { UpdatePage } from "@/features/updates/update-page";

export const Route = createFileRoute("/_auth/update")({
  head: () => ({ meta: [{ title: `${t("shell:titles.update")} · zetta` }] }),
  component: UpdatePage,
});

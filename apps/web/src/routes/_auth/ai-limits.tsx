import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { AiLimitsPage } from "@/features/engine-accounts/ai-limits-page";

export const Route = createFileRoute("/_auth/ai-limits")({
  head: () => ({ meta: [{ title: `${t("shell:titles.aiLimits")} · zetta` }] }),
  component: AiLimitsPage,
});

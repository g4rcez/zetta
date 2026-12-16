import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { UsagePage } from "@/features/usage/usage-page";
import { parseUsageSearch, type UsageSearch } from "@/features/usage/usage-search";

export const Route = createFileRoute("/_auth/usage")({
  head: () => ({ meta: [{ title: `${t("shell:titles.usage")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): UsageSearch => parseUsageSearch(search),
  component: RouteComponent,
});

function RouteComponent() {
  const { identity } = Route.useRouteContext();
  return <UsagePage isAdmin={identity.isAdmin} search={Route.useSearch()} />;
}

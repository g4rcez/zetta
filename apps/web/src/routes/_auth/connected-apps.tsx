import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { t } from "@/i18n";
import { ConnectedAppsPage } from "@/features/connected-apps/connected-apps-page";
import {
  parseConnectedAppsSearch,
  type ConnectedAppsSearch,
} from "@/features/connected-apps/connected-apps-search";

export const Route = createFileRoute("/_auth/connected-apps")({
  head: () => ({ meta: [{ title: `${t("shell:titles.connectedApps")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): ConnectedAppsSearch =>
    parseConnectedAppsSearch(search),
  component: RouteComponent,
});

function RouteComponent() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <ConnectedAppsPage
      search={search}
      setSearch={(next, how) => void navigate({ search: next, replace: how === "replace" })}
    />
  );
}

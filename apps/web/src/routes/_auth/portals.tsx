import { Outlet, createFileRoute, useChildMatches } from "@tanstack/react-router";

import { t } from "@/i18n";
import { PortalsPage } from "@/features/portals/portals-page";

export const Route = createFileRoute("/_auth/portals")({
  head: () => ({ meta: [{ title: `${t("shell:titles.portals")} · zetta` }] }),
  component: RouteComponent,
});

/** The parent of /portals/$portalId: the list shows only when no portal is open. */
function RouteComponent() {
  const child = useChildMatches();
  return child.length ? <Outlet /> : <PortalsPage />;
}

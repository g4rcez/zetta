import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { PortalPage } from "@/features/portals/portal-page";
import { isUuid } from "@/features/shared/search-params";

export const Route = createFileRoute("/_auth/portals_/$portalId")({
  head: () => ({ meta: [{ title: `${t("shell:titles.portal")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { portalId } = Route.useParams();
  return isUuid(portalId) ? <PortalPage portalId={portalId} /> : null;
}

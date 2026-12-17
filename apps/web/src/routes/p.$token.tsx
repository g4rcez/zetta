import { createFileRoute } from "@tanstack/react-router";

import { PortalPublicPage } from "@/features/portal-public/portal-public-page";
import { t } from "@/i18n";

/** A client's page, opened from a link with no account. Never indexed, and the link is not sent on to other sites. */
export const Route = createFileRoute("/p/$token")({
  // The public bar of the app is not drawn: the client sees the portal and nothing of Zetta around it.
  staticData: { publicHeader: "hidden" },
  head: () => ({
    meta: [
      { title: t("portalPublic:title") },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { token } = Route.useParams();
  return <PortalPublicPage token={token} />;
}

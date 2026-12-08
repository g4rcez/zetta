import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { ScreenPage } from "@/features/devices/screen-page";

export const Route = createFileRoute("/_auth/devices_/$id/screen")({
  head: () => ({ meta: [{ title: `${t("shell:titles.screen")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { id } = Route.useParams();
  return <ScreenPage id={id} />;
}

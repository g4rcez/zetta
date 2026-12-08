import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { DevicesPage } from "@/features/devices/devices-page";

export const Route = createFileRoute("/_auth/devices")({
  head: () => ({ meta: [{ title: `${t("shell:titles.devices")} · zetta` }] }),
  component: DevicesPage,
});

import { createFileRoute } from "@tanstack/react-router";

import { NotFound } from "@/components/not-found";
import { t } from "@/i18n";

// Any address no page owns: signed in, it opens inside the app shell instead of a bare "Not Found".
export const Route = createFileRoute("/_auth/$")({
  head: () => ({ meta: [{ title: `${t("shell:notFound.title")} · zetta` }] }),
  component: NotFound,
});

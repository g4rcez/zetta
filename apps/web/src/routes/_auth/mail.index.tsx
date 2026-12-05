import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { MailIndexPage } from "@/features/mail/mail-index-page";

export const Route = createFileRoute("/_auth/mail/")({
  head: () => ({ meta: [{ title: `${t("shell:titles.mail")} · zetta` }] }),
  component: MailIndexPage,
});

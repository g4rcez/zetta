import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { MailConnectPage } from "@/features/mail/mail-connect-page";

export const Route = createFileRoute("/_auth/mail/new")({
  head: () => ({ meta: [{ title: `${t("shell:titles.connectMailbox")} · zetta` }] }),
  component: MailConnectPage,
});

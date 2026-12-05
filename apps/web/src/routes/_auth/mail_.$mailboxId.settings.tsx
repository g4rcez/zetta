import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { MailSettingsPage } from "@/features/mail/mail-settings-page";

export const Route = createFileRoute("/_auth/mail_/$mailboxId/settings")({
  head: () => ({ meta: [{ title: `${t("shell:titles.mailboxSettings")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { mailboxId } = Route.useParams();
  return <MailSettingsPage mailboxId={mailboxId} />;
}

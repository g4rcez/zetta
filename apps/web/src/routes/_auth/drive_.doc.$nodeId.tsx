import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { DocPage } from "@/features/drive/doc-page";

export const Route = createFileRoute("/_auth/drive_/doc/$nodeId")({
  head: () => ({ meta: [{ title: `${t("shell:titles.drive")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { nodeId } = Route.useParams();
  const user = authClient.useSession().data?.user;
  return <DocPage nodeId={nodeId} viewer={user ? { id: user.id, name: user.name } : undefined} />;
}

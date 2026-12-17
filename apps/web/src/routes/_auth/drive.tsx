import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { t } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { DrivePage } from "@/features/drive/drive-page";
import { parseDriveSearch, type DriveSearch } from "@/features/drive/drive-search";

export const Route = createFileRoute("/_auth/drive")({
  head: () => ({ meta: [{ title: `${t("shell:titles.drive")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): DriveSearch => parseDriveSearch(search),
  component: RouteComponent,
});

function RouteComponent() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const viewerId = authClient.useSession().data?.user.id;
  return (
    <DrivePage
      search={search}
      viewerId={viewerId}
      setSearch={(next, how) => void navigate({ search: next, replace: how === "replace" })}
    />
  );
}

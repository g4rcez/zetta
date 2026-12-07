import { createFileRoute } from "@tanstack/react-router";
import { t } from "@/i18n";
import { ServerPage } from "@/features/server-monitor/server-page";
import {
  parseServerSearch,
  withServerSearch,
  type ServerSearch,
} from "@/features/server-monitor/server-search";

export const Route = createFileRoute("/_auth/server")({
  head: () => ({ meta: [{ title: `${t("shell:titles.server")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): ServerSearch => parseServerSearch(search),
  component: RouteComponent,
});

function RouteComponent() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ServerPage
      search={search}
      setSearch={(patch, replace) =>
        void navigate({ search: (prev) => withServerSearch(prev, patch), replace })
      }
    />
  );
}

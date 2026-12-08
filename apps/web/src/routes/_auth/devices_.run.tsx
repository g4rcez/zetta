import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { RunPage } from "@/features/devices/run-page";
import { parseRunSearch, withRunSearch, type RunSearch } from "@/features/devices/run-search";

export const Route = createFileRoute("/_auth/devices_/run")({
  head: () => ({ meta: [{ title: `${t("shell:titles.runCommand")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): RunSearch => parseRunSearch(search),
  component: RouteComponent,
});

function RouteComponent() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <RunPage
      search={search}
      // Choosing where to run replaces the history entry: Back leaves the page instead of undoing each choice.
      setSearch={(patch, { replace = false } = {}) =>
        void navigate({ search: (prev) => withRunSearch(prev, patch), replace })
      }
    />
  );
}

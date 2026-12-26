import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { AddSourcePage } from "@/features/memory/add-source-page";
import { parseAddSourceSearch } from "@/features/memory/add-source-search";

export const Route = createFileRoute("/_auth/memory-add")({
  head: () => ({ meta: [{ title: `${t("shell:titles.addSource")} · zetta` }] }),
  validateSearch: parseAddSourceSearch,
  component: RouteComponent,
});

function RouteComponent() {
  const { from } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AddSourcePage
      from={from ?? "url"}
      setFrom={(v) => void navigate({ search: v === "url" ? {} : { from: v } })}
    />
  );
}

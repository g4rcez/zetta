import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { TeamRolesPage } from "@/features/teams/team-roles";

// `team-roles` is its own page: the `/teams` canvas route has no <Outlet />.
export const Route = createFileRoute("/_auth/team-roles")({
  head: () => ({ meta: [{ title: `${t("shell:titles.teamRoles")} · zetta` }] }),
  component: TeamRolesPage,
});

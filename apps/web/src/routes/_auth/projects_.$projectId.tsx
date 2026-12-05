import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { ProjectPage } from "@/features/projects/project-page";

export const Route = createFileRoute("/_auth/projects_/$projectId")({
  head: () => ({ meta: [{ title: `${t("shell:titles.project")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { projectId } = Route.useParams();
  return <ProjectPage id={projectId} />;
}

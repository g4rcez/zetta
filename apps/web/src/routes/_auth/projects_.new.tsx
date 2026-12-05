import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { NewProjectPage } from "@/features/projects/new-project-page";

export const Route = createFileRoute("/_auth/projects_/new")({
  head: () => ({ meta: [{ title: `${t("shell:titles.newProject")} · zetta` }] }),
  component: NewProjectPage,
});

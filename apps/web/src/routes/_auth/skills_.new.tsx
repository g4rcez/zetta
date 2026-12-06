import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { NewSkillPage } from "@/features/skills/new-skill-page";

export const Route = createFileRoute("/_auth/skills_/new")({
  head: () => ({ meta: [{ title: `${t("skills:new.title")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const navigate = Route.useNavigate();
  return <NewSkillPage onBack={() => void navigate({ to: "/skills" })} />;
}

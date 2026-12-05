import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { ArtifactPage } from "@/features/artifacts/artifact-page";

export const Route = createFileRoute("/_auth/artifacts/$artifactId")({
  head: () => ({ meta: [{ title: `${t("shell:titles.artifact")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { artifactId } = Route.useParams();
  return <ArtifactPage id={artifactId} />;
}

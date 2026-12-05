import { createFileRoute } from "@tanstack/react-router";

import { t } from "@/i18n";
import { VmConsole } from "@/features/studio/vm-viewer";

/** A computer's screen alone, filling its own browser window (opened from "Open in new window"). */
export const Route = createFileRoute("/_auth/computer/$vmId")({
  // No shell: this window holds one computer's screen and nothing else.
  staticData: { shell: false },
  head: () => ({ meta: [{ title: `${t("shell:titles.computer")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { vmId } = Route.useParams();
  return (
    <div className="h-svh p-4">
      <VmConsole vmId={vmId} popout={false} />
    </div>
  );
}

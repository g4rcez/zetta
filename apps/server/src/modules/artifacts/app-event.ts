// A file a bot delivers is an event routines can listen for ("artifact.published"). The routine that made the file (when one did) is named,
// so it is never started by its own output.
import { tenant } from "@zetta/db";
import type { Database } from "@zetta/db";
import { eq } from "@zetta/db/query";
import type { artifact } from "@zetta/db/schema/artifacts";
import { routineRun } from "@zetta/db/schema/features";

import { publishAppEvent } from "../events/app-events";

export function createArtifactAppEvent(db: Database) {
  return async function onPublished(row: typeof artifact.$inferSelect) {
    const [run] = row.routineRunId
      ? await tenant.run(row.workspaceId, () =>
          db
            .select({ routineId: routineRun.routineId })
            .from(routineRun)
            .where(eq(routineRun.id, row.routineRunId!)),
        )
      : [];
    publishAppEvent({
      name: "artifact.published",
      workspaceId: row.workspaceId,
      ownerUserId: row.ownerUserId,
      subjectId: row.id,
      botId: row.botId,
      routineId: run?.routineId ?? null,
      data: {
        artifactId: row.id,
        title: row.title,
        kind: row.kind,
        fileName: row.fileName,
        botId: row.botId,
      },
    });
  };
}

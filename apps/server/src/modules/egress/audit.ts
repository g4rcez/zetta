import { tenant, type Database } from "@zetta/db";
import { audit } from "../features/audit";
import type { EgressServiceDeps } from "./service";

/**
 * The record that a lease really carried a request through a person's computer: written once, on the lease's first connection, as
 * `device:egress` for the person, the bot and the computer (never what was requested). The connection that triggers it belongs to a
 * listener, not to a request, so the workspace of the run that asked for the lease is taken here, when the lease is made.
 */
export function egressUseRecorder(
  db: Pick<Database, "insert">,
): NonNullable<EgressServiceDeps["bindUse"]> {
  return ({ userId, botId, deviceId }) => {
    const workspace = tenant.current();
    return () => {
      const write = () =>
        void audit(db, userId, {
          kind: "tool_call",
          outcome: "ok",
          botId: botId || undefined,
          subjectId: deviceId,
          detail: "device:egress",
        });
      if (workspace) tenant.run(workspace, write);
      else write();
    };
  };
}

/** The workspace of the run that asks for a lease, kept for the checks a listener's connections make later (see `bindContext`). */
export const egressContext: NonNullable<EgressServiceDeps["bindContext"]> = () => {
  const workspace = tenant.current();
  return (work) => (workspace ? tenant.run(workspace, work) : work());
};

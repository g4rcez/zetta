import { serverOrigin } from "@/lib/server-origin";
import { withWorkspace } from "@/lib/workspace-scope";
import { call } from "../chat/chat-client";

/** How a command ended, as the server tells it (modules/terminal/service.ts). */
export type RunEnd = {
  type: "end";
  status: "done" | "cancelled" | "stopped" | "refused" | "unreachable" | "failed";
  exitCode: number | null;
  truncated: boolean;
  refused?: "off" | "needs_confirm" | "busy";
};

export const runApi = {
  /** Starts a command. `confirm` is the person's yes to the extra question a command that deletes, uses root or sends mail asks. */
  start: (input: { target: string; command: string; confirm?: "guarded" }) =>
    call<{ runId: string }>("/api/terminal/runs", "POST", input),
  /** Asks a running command to stop. */
  stop: (runId: string) =>
    call<{ ok: true }>(`/api/terminal/runs/${encodeURIComponent(runId)}`, "DELETE"),
  /** The event stream of what a command prints, from its start (an EventSource sends no header: the workspace goes in the address). */
  outputUrl: (runId: string) =>
    withWorkspace(new URL(`/api/terminal/runs/${encodeURIComponent(runId)}/output`, serverOrigin()))
      .href,
};

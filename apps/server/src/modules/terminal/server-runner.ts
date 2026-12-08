import { hostRunner } from "../playground/runner-host";
import { pickRunner } from "../playground/host-gate";
import { PLAYGROUND_LIMITS } from "../playground/languages";
import type { Runner } from "../playground/types";

export type ServerRun = {
  status: "ok" | "failed" | "timeout" | "cancelled";
  exitCode: number | null;
  /** What it printed: stdout, then stderr. */
  output: string;
  truncated: boolean;
};

/**
 * Where a command run "on the server" goes. It is a sandbox, not a shell on the server's own files: the playground's bash runner. In a
 * container when this server has them (nothing of the host is reachable); on the host itself only when the administrator turned on
 * `hostRunner` (the same switch the playground uses). The command comes back all at once, when it ends.
 */
export function createServerRunner(deps: {
  /** The runners this server has. The host runner is always there; the gate decides whether it may be used. */
  runners: Partial<Record<"host" | "container", Runner>>;
  /** Whether code may run on the host right now (`codeAccess.hostRunner`), asked on every call. */
  hostCode: () => boolean;
}) {
  const { runners, hostCode } = deps;
  const choose = () => {
    if (runners.container) return { where: "container" as const, runner: runners.container };
    const host = pickRunner(runners, "host", hostCode);
    return "runner" in host ? { where: "host" as const, runner: host.runner } : null;
  };
  return {
    /** What would run a command now, or null when nothing may. */
    where: () => choose()?.where ?? null,
    async run(command: string, signal: AbortSignal): Promise<ServerRun> {
      const chosen = choose();
      if (!chosen) throw new Error("no runner");
      const result = await chosen.runner(
        {
          language: "bash",
          entry: "main.sh",
          files: [{ path: "main.sh", content: command }],
          inputs: {},
          timeoutMs: PLAYGROUND_LIMITS.maxTimeoutMs,
        },
        signal,
      );
      return {
        status: result.status,
        exitCode: result.exitCode,
        output: `${result.stdout}${result.stderr}`,
        truncated: result.truncated,
      };
    },
  };
}
export type ServerRunner = ReturnType<typeof createServerRunner>;

/** The runners as the playground builds them: the host runner, and the container one when there is one. */
export const withHost = (container?: Runner): Partial<Record<"host" | "container", Runner>> => ({
  host: hostRunner,
  ...(container ? { container } : {}),
});

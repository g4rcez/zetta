/**
 * The container engine (Docker or Podman) the server uses to run a service of its own, and one way to call it. `ZETTA_DOCKER_BIN` names
 * the binary; without it the first of `docker` and `podman` on PATH is used. Commands get only PATH, HOME and DOCKER_HOST.
 */
export type RunResult = { code: number; stdout: string; stderr: string };
export type Run = (args: string[], timeoutMs?: number) => Promise<RunResult>;
export type ContainerRuntime = { bin: string; run: Run };

export function containerBin(
  env: NodeJS.ProcessEnv = process.env,
  which: (name: string) => string | null = (name) => Bun.which(name),
): string | null {
  return env.ZETTA_DOCKER_BIN || which("docker") || which("podman");
}

export function createRun(bin: string, env: NodeJS.ProcessEnv = process.env): Run {
  return async (args, timeoutMs = 60_000) => {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const p = Bun.spawn([bin, ...args], {
        stdout: "pipe",
        stderr: "pipe",
        env: {
          PATH: env.PATH ?? "",
          HOME: env.HOME ?? "",
          ...(env.DOCKER_HOST ? { DOCKER_HOST: env.DOCKER_HOST } : {}),
        },
        signal,
      });
      const [stdout, stderr] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
      ]);
      const code = await p.exited;
      return signal.aborted
        ? { code: -1, stdout, stderr: `timed out after ${Math.round(timeoutMs / 1000)}s` }
        : { code, stdout, stderr };
    } catch (e) {
      return { code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
    }
  };
}

/** The engine of this server, or null when there is none to call. */
export function findRuntime(): ContainerRuntime | null {
  const bin = containerBin();
  return bin ? { bin, run: createRun(bin) } : null;
}

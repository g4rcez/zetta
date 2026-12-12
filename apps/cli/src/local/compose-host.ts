// The Docker install as the supervisor sees it: a git clone that install.sh built, updated with `git pull` and the installer it brings.
import type { Exec } from "./exec";
import type { LocalInstall } from "./install";
import { recoverInterrupted } from "./record";
import { readLast } from "./state";
import type { SupervisedHost } from "./supervisor";
import { headOf, remoteHeadOf, runUpdate, type UpdateDeps } from "./update";

export type ComposeHostOptions = {
  /** Replaceable so a test needs no git. */
  update?: typeof runUpdate;
  now?: () => number;
};

export function composeHost(
  install: LocalInstall,
  token: string,
  exec: Exec,
  options: ComposeHostOptions = {},
): SupervisedHost {
  const update = options.update ?? runUpdate;
  const { now } = options;
  const { paths } = install;
  return {
    apiUrl: install.apiUrl,
    token,
    head: () => headOf(install.dir, exec),
    remoteHead: () => remoteHeadOf(install.dir, exec),
    update: (onProgress) => {
      const deps: UpdateDeps = {
        exec,
        ...(now ? { now: () => new Date(now()) } : {}),
        ...(onProgress ? { onProgress } : {}),
      };
      return update(install, deps);
    },
    readLast: () => readLast(install.paths.last),
    recover: async () =>
      recoverInterrupted(
        { state: paths.state, lock: paths.lock, last: paths.last, log: paths.updateLog },
        (await headOf(install.dir, exec)) ?? "",
        now ? () => new Date(now()) : undefined,
      ),
  };
}

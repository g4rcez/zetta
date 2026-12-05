/**
 * Recovery walks every workspace looking for work a dead process left behind. Until another process dies there is nothing new to find,
 * so each tick asks one question of the instance table first. It still walks now and then, for a process that was declared dead and
 * wrote something afterwards.
 */
export function createRecoveryGate(deps: {
  /** Changes when an instance dies; undefined when recovery must always look (modules/runtime/instance.ts `deadInstances`). */
  dead: () => Promise<string | undefined>;
  now?: () => number;
  everyMs?: number;
}) {
  const now = deps.now ?? Date.now;
  const everyMs = deps.everyMs ?? 10 * 60_000;
  let seen: string | undefined;
  let at = Number.NEGATIVE_INFINITY;
  /** Runs `recover` when there may be something to recover. A recovery that fails is tried again at the next call. */
  return async function whenNeeded(recover: () => Promise<unknown>) {
    const dead = await deps.dead().catch(() => undefined);
    if (dead !== undefined && dead === seen && now() - at < everyMs) return false;
    await recover();
    seen = dead;
    at = now();
    return true;
  };
}

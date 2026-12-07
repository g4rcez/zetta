/**
 * What the server's 30-second tick runs, and for which workspaces. Each workspace is asked once, in one query, which units have work;
 * only those run. Asking each unit to look for itself costs an idle workspace some hundred queries a tick, which a server with many
 * workspaces pays for every one of them.
 *
 * A missed question would mean work that never happens, so the ticker errs toward running: a unit's `work` condition is the one its
 * own tick selects by, or one that is cheaper and holds more often; a probe that fails runs everything; a workspace seen for the first time runs everything; and every workspace
 * runs everything again about once an hour, which is also when old rows get purged.
 */
import { sql, type SQL } from "@zetta/db/query";

export type Unit = {
  name: string;
  /** SQL that is true when the workspace the query runs in has something for this unit. Without it the unit always runs. */
  work?: ((now: Date) => SQL) | undefined;
  /** At most this often in each workspace, for work that does not need the next tick. */
  everyMs?: number;
  run: () => unknown;
};

/** One row, one boolean for each unit that has a condition. */
export function probeQuery(units: Unit[], now: Date): SQL {
  const columns = units
    .filter((u) => u.work)
    .map((u) => sql`${u.work!(now)} as ${sql.identifier(u.name)}`);
  return sql`select ${sql.join(columns, sql`, `)}`;
}

/** A unit's lane for one tick: `each` runs the unit's work for one workspace. */
type Lane = (
  name: string,
  work: (each: (workspaceId: string, run: () => unknown) => Promise<unknown>) => Promise<void>,
) => Promise<unknown>;

export function createTicker(deps: {
  units: Unit[];
  /** The workspaces that run work now. */
  workspaces: () => Promise<string[]>;
  inWorkspace: <T>(workspaceId: string, work: () => Promise<T>) => Promise<T>;
  /** The names of `units` that have work in the workspace the call runs in. */
  probe: (units: Unit[], now: Date) => Promise<Set<string>>;
  /** Runs one unit's lane: it must not let a failure reach the others (see background.ts). */
  lane: Lane;
  now?: () => Date;
  /** Every workspace runs everything once in this many ticks, each on its own tick. */
  fullEvery?: number;
  log?: (line: string) => void;
  /** Told after each run of a unit in a workspace: how long it took, and what it threw (see status.ts). */
  onRun?: (name: string, ms: number, error?: unknown) => void;
}) {
  const now = deps.now ?? (() => new Date());
  const fullEvery = deps.fullEvery ?? 120;
  const seen = new Set<string>();
  const lastRun = new Map<string, number>();
  let beat = 0;

  return async function tick() {
    const at = now();
    const turn = beat++;
    const wanted = new Map<Unit, string[]>(deps.units.map((u) => [u, []]));
    for (const id of await deps.workspaces()) {
      const first = !seen.has(id);
      // The last digits of a UUID v7 are random: they spread the hourly full pass over the hour.
      const full =
        first || (turn + (Number.parseInt(id.slice(-6), 16) % fullEvery)) % fullEvery === 0;
      seen.add(id);
      const due = deps.units.filter(
        (u) =>
          full || !u.everyMs || +at - (lastRun.get(`${u.name}:${id}`) ?? -Infinity) >= u.everyMs,
      );
      let found: Set<string> | undefined;
      if (!full)
        found = await deps
          .inWorkspace(id, () =>
            deps.probe(
              due.filter((u) => u.work),
              at,
            ),
          )
          .catch((e: unknown) => {
            deps.log?.(`ticker: probe failed name=${(e as Error | undefined)?.name ?? typeof e}`);
            return undefined;
          });
      for (const u of due) {
        if (found && u.work && !found.has(u.name)) continue;
        wanted.get(u)!.push(id);
        if (u.everyMs) lastRun.set(`${u.name}:${id}`, +at);
      }
    }
    // One lane for each unit, as before: a slow one delays only itself.
    await Promise.all(
      [...wanted]
        .filter(([, ids]) => ids.length)
        .map(([unit, ids]) =>
          deps.lane(unit.name, async (each) => {
            let failure: unknown;
            for (const id of ids) {
              const started = performance.now();
              try {
                await each(id, unit.run);
                deps.onRun?.(unit.name, performance.now() - started);
              } catch (e) {
                deps.onRun?.(unit.name, performance.now() - started, e);
                failure ??= e;
              }
            }
            if (failure !== undefined) throw failure;
          }),
        ),
    );
  };
}

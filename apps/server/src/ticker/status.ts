/**
 * What each background unit did on the server's tick: when it last ran, how long that took, how often it has failed. Memory only, for
 * the Server page. Numbers and the name of an error's class, never its message: a failure's text can quote a row.
 */
export type UnitStatus = {
  name: string;
  /** Times it ran in a workspace since this process started. */
  runs: number;
  failures: number;
  lastRunAt: string | null;
  lastMs: number | null;
  /** The class of the last failure (`TypeError`), cleared by the next run that succeeds. */
  lastError: string | null;
};

const units = new Map<string, UnitStatus>();

const entry = (name: string): UnitStatus => {
  let u = units.get(name);
  if (!u) {
    u = { name, runs: 0, failures: 0, lastRunAt: null, lastMs: null, lastError: null };
    units.set(name, u);
  }
  return u;
};

/** The units the ticker will run, so one that has had nothing to do yet is still listed. */
export function registerUnits(names: readonly string[]) {
  for (const name of names) entry(name);
}

export function recordUnitRun(name: string, ms: number, error?: unknown) {
  const u = entry(name);
  u.runs++;
  u.lastRunAt = new Date().toISOString();
  u.lastMs = Math.round(ms);
  if (error === undefined) u.lastError = null;
  else {
    u.failures++;
    u.lastError = error instanceof Error ? error.name : typeof error;
  }
}

export const unitStatuses = (): UnitStatus[] =>
  [...units.values()].sort((a, b) => a.name.localeCompare(b.name));

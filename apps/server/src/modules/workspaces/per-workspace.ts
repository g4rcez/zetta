import { tenant } from "@zetta/db";

/**
 * What a background unit keeps between ticks, one for each workspace. The ticker runs one instance of a unit once for every workspace
 * (each.ts), so a plain variable would be shared by all of them: "did the hourly purge run?" would be answered by the first one.
 */
export function perWorkspace<T>(init: () => T): () => T {
  const states = new Map<string, T>();
  return () => {
    const key = tenant.current() ?? "";
    let state = states.get(key);
    if (state === undefined) states.set(key, (state = init()));
    return state;
  };
}

/** True at most once every `everyMs` in each workspace; asking with a true answer marks it done. */
export function everyPerWorkspace(everyMs: number): (now: number) => boolean {
  const last = perWorkspace(() => ({ at: Number.NEGATIVE_INFINITY }));
  return (now) => {
    const mine = last();
    if (now - mine.at < everyMs) return false;
    mine.at = now;
    return true;
  };
}

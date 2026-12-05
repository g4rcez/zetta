import type { Database } from "@zetta/db";

import { probeQuery, type Unit } from "./ticker";

/** Asks the database, for the workspace the call runs in, which of `units` have work. */
export async function probe(db: Pick<Database, "execute">, units: Unit[], now: Date) {
  if (!units.length) return new Set<string>();
  const found = await db.execute<Record<string, boolean>>(probeQuery(units, now));
  const row = found.rows[0] ?? {};
  return new Set(Object.keys(row).filter((name) => row[name]));
}

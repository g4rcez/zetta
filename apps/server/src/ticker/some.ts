import { sql, type SQL } from "@zetta/db/query";

/** Whether `from` has at least one row that matches. What a unit's `work` condition is made of (ticker.ts). */
export const some = (from: object, where: SQL | undefined): SQL =>
  sql`exists (select 1 from ${from} where ${where ?? sql`true`})`;

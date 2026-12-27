// Test-only: for the proofs that run today's code on a frozen migration.
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";

type Owner = {
  query<T extends Record<string, unknown>>(sql: string): Promise<{ rows: T[] }>;
};

/**
 * Adds the tables and columns today's schema has and the frozen one lacks, so that the app's own statements run. Types and plain defaults
 * only, and nothing required: a row a proof writes by hand knows none of them. What the frozen schema has is never touched, because its
 * constraints are what these proofs check.
 */
export async function addLaterSchema(owner: Owner, tables: readonly PgTable[]) {
  const { rows } = await owner.query<{ name: string }>(
    "select table_name || '.' || column_name as name from information_schema.columns where table_schema = 'zetta'",
  );
  const there = new Set(rows.map((row) => row.name));
  for (const { name: table, columns } of tables.map(getTableConfig)) {
    if (!rows.some((row) => row.name.startsWith(`${table}.`)))
      await owner.query(`create table "${table}" ()`);
    for (const column of columns) {
      if (there.has(`${table}.${column.name}`)) continue;
      const plain = typeof column.default === "string" ? ` default '${column.default}'` : "";
      await owner.query(
        `alter table "${table}" add column "${column.name}" ${column.getSQLType()}${plain}`,
      );
    }
  }
}

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, eq, getTableColumns, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { task } from "@zetta/db/schema/tasks";
import { uuidv7 } from "@zetta/core/uuid";
import { cleanupTestUsers } from "../test-support/db-cleanup";
import { keyset } from "./pagination";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const owner = `page-${uuidv7()}`;

suite("keyset pagination against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  // Three rows a microsecond apart, which a JS `Date` cannot tell from each other, then two with the very same instant.
  const stamps = [
    "2026-01-02 03:04:05.000001+00",
    "2026-01-02 03:04:05.000002+00",
    "2026-01-02 03:04:05.000003+00",
    "2026-01-02 03:04:05.5+00",
    "2026-01-02 03:04:05.5+00",
  ];
  const list = (cursor: string | undefined, direction: "asc" | "desc") => {
    const k = keyset(
      [
        { expr: task.updatedAt, type: "timestamptz" },
        { expr: task.id, type: "uuid" },
      ],
      direction,
      { cursor, limit: 1 },
    );
    return db
      .select({ ...getTableColumns(task), cursorKey: k.key })
      .from(task)
      .where(and(eq(task.ownerUserId, owner), k.after))
      .orderBy(...k.orderBy)
      .limit(k.limit)
      .then((rows) => k.page(rows));
  };

  beforeAll(async () => {
    await db.insert(user).values({ id: owner, name: owner, email: `${owner}@example.invalid` });
    for (const [i, stamp] of stamps.entries())
      await db.insert(task).values({
        ownerUserId: owner,
        title: `row ${i}`,
        updatedAt: sql`${stamp}::timestamptz` as never,
      });
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [owner]);
    await db.$client.end();
  });

  for (const direction of ["asc", "desc"] as const)
    test(`walks ${direction} one row at a time with no row lost or repeated`, async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await list(cursor, direction);
        seen.push(...page.items.map((r) => r.title));
        expect(seen.length).toBeLessThanOrEqual(stamps.length);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen.toSorted()).toEqual(["row 0", "row 1", "row 2", "row 3", "row 4"]);
      const inOrder = direction === "asc" ? seen.slice(0, 3) : seen.slice(-3).toReversed();
      expect(inOrder).toEqual(["row 0", "row 1", "row 2"]);
    });
});

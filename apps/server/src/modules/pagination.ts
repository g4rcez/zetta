/**
 * Cursor pagination for every list GET: `?cursor=&limit=` in, `{ items, nextCursor }` out (`@zetta/core/page`).
 *
 * A cursor is base64url JSON and carries no secret. It is not signed: every query keeps its access `WHERE`, so an edited cursor can
 * only move through rows the person may already see. A cursor that cannot be read is a `ZodError`, which every route answers as 400.
 */
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, type Page } from "@zetta/core/page";
import { asc, desc, sql, type SQL, type SQLWrapper } from "@zetta/db/query";
import { z } from "zod";

/** Routes parse the query string with this, or spread `.shape` into their own filter schema. */
export const pageQuery = z.object({
  cursor: z.string().min(1).max(4096).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type PageQuery = z.infer<typeof pageQuery>;
/** What a store takes: both are optional for callers that are not a route. */
export type PageInput = { cursor?: string; limit?: number };

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
function decode<T>(raw: string, schema: z.ZodType<T>): T {
  return z
    .string()
    .transform((text, ctx) => {
      try {
        return JSON.parse(Buffer.from(text, "base64url").toString("utf8")) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "Bad cursor", path: ["cursor"] });
        return z.NEVER;
      }
    })
    .pipe(schema)
    .parse(raw);
}

const limitOf = (limit: number | undefined) =>
  Math.min(Math.max(Math.trunc(limit ?? PAGE_LIMIT_DEFAULT), 1), PAGE_LIMIT_MAX);

const offsetCursor = z.strictObject({ v: z.literal(1), o: z.number().int().min(0) });

/** A page of a list that is built in memory (a registry, a provider's answer, merged sources). `all` must be in a stable order. */
export function pageArray<T>(all: readonly T[], input: PageInput = {}): Page<T> {
  const limit = limitOf(input.limit);
  const start = input.cursor ? decode(input.cursor, offsetCursor).o : 0;
  const items = all.slice(start, start + limit);
  const end = start + items.length;
  return { items, nextCursor: end < all.length ? encode({ v: 1, o: end }) : null };
}

// The top of Postgres `integer`: a bigger number would fail in the query instead of as a bad cursor.
const seqCursor = z.strictObject({
  v: z.literal(1),
  q: z.number().int().min(1).max(2_147_483_647),
});
/** The cursor of a list read backwards by a chat's `seq`: the next page holds what comes before this number. */
export const encodeSeqCursor = (seq: number) => encode({ v: 1, q: seq });
export const decodeSeqCursor = (raw: string) => decode(raw, seqCursor).q;

/** The database type of a key, which says how its text in the cursor is checked and cast back. */
export type KeyType = "timestamptz" | "uuid" | "text" | "int" | "boolean";
export type SortKey = { expr: SQLWrapper; type: KeyType };

const KEY_TEXT: Record<KeyType, z.ZodType<string>> = {
  // What Postgres prints for a timestamptz: it keeps the microseconds, which a JS `Date` would lose.
  timestamptz: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d){0,2}$/),
  uuid: z.uuid(),
  // A NUL byte is not valid in Postgres text.
  text: z
    .string()
    .max(1000)
    .refine((v) => !v.includes("\0")),
  int: z.string().regex(/^-?\d{1,15}$/),
  boolean: z.enum(["true", "false"]),
};

/**
 * A keyset over database columns. Rules the keys must follow:
 * - the last key is unique (usually `id`), so no two rows have the same position;
 * - every key sorts in the one `direction`;
 * - no key is ever NULL (wrap a nullable column in `coalesce`).
 *
 * ```ts
 * const k = keyset([{ expr: task.updatedAt, type: "timestamptz" }, { expr: task.id, type: "uuid" }], "desc", q);
 * const rows = await db.select({ ...getTableColumns(task), cursorKey: k.key }).from(task)
 *   .where(and(visible, k.after)).orderBy(...k.orderBy).limit(k.limit);
 * return k.page(rows); // `{ items, nextCursor }`, with `cursorKey` taken out of each row
 * ```
 *
 * `sort` names the order when a route offers more than one: a cursor made for another order is refused.
 */
export function keyset(
  keys: readonly SortKey[],
  direction: "asc" | "desc",
  input: PageInput = {},
  sort = "",
) {
  const limit = limitOf(input.limit);
  const schema = z.strictObject({
    v: z.literal(1),
    s: z.literal(sort),
    k: z.tuple(
      keys.map((key) => KEY_TEXT[key.type]) as [z.ZodType<string>, ...z.ZodType<string>[]],
    ),
  });
  const values = input.cursor ? decode(input.cursor, schema).k : undefined;
  const list = (parts: SQL[]) => sql.join(parts, sql`, `);
  const after = values
    ? sql`(${list(keys.map((key) => sql`${key.expr}`))}) ${sql.raw(direction === "desc" ? "<" : ">")} (${list(
        keys.map((key, i) => sql`${values[i]}::${sql.raw(key.type)}`),
      )})`
    : undefined;
  return {
    /** Select this beside the rows, as `cursorKey`: it is the position of each row. */
    key: sql<string[]>`json_build_array(${list(keys.map((key) => sql`(${key.expr})::text`))})`,
    /** The rows past the cursor; `undefined` on the first page, which `and()` ignores. */
    after,
    orderBy: keys.map((key) => (direction === "desc" ? desc(key.expr) : asc(key.expr))),
    /** One more than the page, to know whether another page follows. */
    limit: limit + 1,
    page<R extends { cursorKey: string[] }>(rows: readonly R[]): Page<Omit<R, "cursorKey">> {
      const kept = rows.slice(0, limit);
      const last = kept.at(-1);
      return {
        items: kept.map((row) => {
          const copy: Omit<R, "cursorKey"> & { cursorKey?: string[] } = { ...row };
          delete copy.cursorKey;
          return copy;
        }),
        nextCursor:
          rows.length > limit && last ? encode({ v: 1, s: sort, k: last.cursorKey }) : null,
      };
    },
  };
}

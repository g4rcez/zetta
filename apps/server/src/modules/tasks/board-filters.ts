/**
 * The task board's filters, in SQL. They mean what `applyFilters` and `groupTasks` of the web app
 * (`features/tasks/task-filters.ts`) mean: change both together.
 */
import { TASK_EXCERPT_CHARS } from "@zetta/core/mentions";
import type { Database } from "@zetta/db";
import { and, eq, gte, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { task, TASK_PRIORITIES, TASK_STATUSES } from "@zetta/db/schema/tasks";
import { z } from "zod";
import { sharedChiefIds } from "../workspaces/chief";

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = { day: DAY_MS, week: 7 * DAY_MS, month: 30 * DAY_MS } as const;

/** A NUL byte is not valid in Postgres text. */
const text = z
  .string()
  .max(1000)
  .refine((v) => !v.includes("\0"));
/** Values joined with commas, as the address of the board carries them. */
const commas = z
  .string()
  .max(4000)
  .transform((all) => all.split(",").filter(Boolean));
const window = z.enum(["any", "day", "week", "month"]);
const uuid = z.uuid();

/** The query string of the board's list and summary. `labels` is the one repeated parameter: a label may hold a comma. */
export const boardQuery = z.object({
  q: text.optional(),
  /** Bot ids, and `none` (no bot), `bots` (any bot's own work) and `me` (asked of the viewer). Anything else matches nothing. */
  botIds: commas.optional(),
  statuses: commas.pipe(z.array(z.enum(TASK_STATUSES))).optional(),
  stage: z.enum(["any", "open", "done"]).optional(),
  priorities: commas.pipe(z.array(z.enum(TASK_PRIORITIES))).optional(),
  labels: z.array(text).max(100).optional(),
  thread: z.enum(["any", "with", "without"]).optional(),
  project: z.union([z.literal("none"), uuid]).optional(),
  updated: window.optional(),
  created: window.optional(),
  sort: z.enum(["default", "updated", "created", "title"]).optional(),
  /** One column of the board grouped by assignee: `person:<user id>`, a bot id, or `none`. */
  owner: z.union([z.literal("none"), uuid, text.regex(/^person:./)]).optional(),
  /** Lists the steps of this task. Without it, only tasks that are not steps. */
  parentTaskId: uuid.optional(),
});
export type BoardFilters = z.infer<typeof boardQuery>;

/** The bots the viewer's bot list shows. A task of any other bot (archived, not theirs) sits under "Unassigned". */
const knownBots = (db: Database, userId: string) =>
  db
    .select({ id: bot.id })
    .from(bot)
    .where(
      and(
        or(
          eq(bot.ownerUserId, userId),
          eq(bot.visibility, "team"),
          inArray(bot.id, sharedChiefIds(db, userId)),
        ),
        eq(bot.archived, false),
      ),
    );

/** The column a task sits in when the board is grouped by assignee: the key `groupTasks` gives it. */
export const ownerKey = (db: Database, userId: string) =>
  sql<string>`case when ${task.assignee} = 'person' then 'person:' || ${task.assigneeUserId} when ${inArray(task.botId, knownBots(db, userId))} then ${task.botId}::text else 'none' end`;

function inColumn(db: Database, userId: string, owner: string): SQL | undefined {
  if (owner.startsWith("person:"))
    return and(eq(task.assignee, "person"), eq(task.assigneeUserId, owner.slice("person:".length)));
  if (owner !== "none") return and(eq(task.assignee, "bot"), eq(task.botId, owner));
  return and(
    eq(task.assignee, "bot"),
    or(isNull(task.botId), sql`not (${inArray(task.botId, knownBots(db, userId))})`),
  );
}

function ofBots(userId: string, chosen: string[]): SQL {
  const ids = chosen.filter((id) => uuid.safeParse(id).success);
  return (
    or(
      ids.length ? inArray(task.botId, ids) : undefined,
      chosen.includes("none") ? isNull(task.botId) : undefined,
      chosen.includes("bots") ? and(eq(task.assignee, "bot"), isNotNull(task.botId)) : undefined,
      chosen.includes("me")
        ? and(eq(task.assignee, "person"), eq(task.assigneeUserId, userId))
        : undefined,
    ) ?? sql`false`
  );
}

const since = (
  column: typeof task.updatedAt | typeof task.createdAt,
  w: BoardFilters["updated"],
) => (w && w !== "any" ? gte(column, new Date(Date.now() - WINDOW_MS[w])) : undefined);

/** Every filter but the visibility and the level (task or step), which the store adds. */
export function boardConditions(
  db: Database,
  userId: string,
  f: BoardFilters,
): (SQL | undefined)[] {
  const q = f.q?.trim().toLowerCase();
  return [
    // The board shows, and searched, only the start of a description (`excerpt`).
    q
      ? or(
          sql`strpos(lower(${task.title}), ${q}) > 0`,
          sql`strpos(lower(left(${task.description}, ${TASK_EXCERPT_CHARS})), ${q}) > 0`,
        )
      : undefined,
    f.botIds?.length ? ofBots(userId, f.botIds) : undefined,
    f.statuses?.length ? inArray(task.status, f.statuses) : undefined,
    f.stage === "open" ? ne(task.status, "done") : undefined,
    f.stage === "done" ? eq(task.status, "done") : undefined,
    f.priorities?.length ? inArray(task.priority, f.priorities) : undefined,
    f.labels?.length
      ? sql`${task.labels} && array[${sql.join(
          f.labels.map((l) => sql`${l}`),
          sql`, `,
        )}]::text[]`
      : undefined,
    f.thread === "with" ? isNotNull(task.conversationId) : undefined,
    f.thread === "without" ? isNull(task.conversationId) : undefined,
    f.project === "none" ? isNull(task.projectId) : undefined,
    f.project && f.project !== "none" ? eq(task.projectId, f.project) : undefined,
    since(task.updatedAt, f.updated),
    since(task.createdAt, f.created),
    f.owner ? inColumn(db, userId, f.owner) : undefined,
  ];
}

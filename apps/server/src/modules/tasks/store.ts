import { mentionsExcerpt, TASK_EXCERPT_CHARS } from "@zetta/core/mentions";
import type { Urgency } from "@zetta/core/attention-kinds";
import type { Page } from "@zetta/core/page";
import type { Database } from "@zetta/db";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQLWrapper,
} from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { message } from "@zetta/db/schema/chat";
import { orgPosition } from "@zetta/db/schema/org";
import { userPreference } from "@zetta/db/schema/preferences";
import { team } from "@zetta/db/schema/teams";
import {
  task,
  TASK_ASSIGNEES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TaskFollowUp,
  type TaskPriority,
  type TaskStatus,
} from "@zetta/db/schema/tasks";
import { closeAttentionKey, raiseAttention } from "../features/attention";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type KeyType, type PageInput } from "../pagination";
import { ownedProject, projectForTask } from "../projects/auto-join";
import { instanceId, recoverable } from "../runtime/instance";
import { createTeamPeople } from "../teams/people";
import { boardConditions, ownerKey, type BoardFilters } from "./board-filters";
import {
  MAX_CHECK_AHEAD_MS,
  MAX_SUBTASKS,
  MAX_SUBTASKS_PER_ADD,
  OPEN_STATUSES,
  PROGRESS_MAX,
  QUIET_MS,
  TaskRuleError,
} from "./follow-up";
import { some } from "../../ticker/some";
import { publishAppEvent } from "../events/app-events";

export { TASK_ASSIGNEES, TASK_PRIORITIES, TASK_STATUSES };
/**
 * A task as the board shows it: `assigneeName` is the person it is assigned to, when it is a person task, and `assigneeTitle` their job
 * title (else the title of their company-chart seat; empty when neither is written).
 */
export type Task = typeof task.$inferSelect & {
  assigneeName: string | null;
  assigneeTitle: string;
};
/** A task as the board's list carries it: the start of the description in place of all of it. The task page asks for the task. */
export type TaskSummary = Omit<Task, "description"> & { excerpt: string };
/** One row of the board's list: how many of its steps are done, in place of the steps. */
export type TaskListItem = TaskSummary & { subtaskCount: { done: number; total: number } };
/**
 * The board's numbers. `total` and `open` (not Done) count every task; `matching`, `byStatus` and `byOwner` those that pass the
 * filters. `byOwner` is keyed as the board groups by assignee, in column order, and `ownerNames` names its people.
 */
export type TaskBoardSummary = {
  total: number;
  matching: number;
  open: number;
  byStatus: Partial<Record<TaskStatus, number>>;
  byOwner: Record<string, number>;
  ownerNames: Record<string, string>;
  labels: string[];
};
/** A top-level task with its subtasks (oldest first), as a bot reads the board. */
export type TaskWithSubtasks = Task & { subtasks: Task[] };

const isOpen = (status: TaskStatus) => (OPEN_STATUSES as readonly string[]).includes(status);

/** Tasks, or the steps of one task. */
const level = (f: BoardFilters) =>
  f.parentTaskId ? eq(task.parentTaskId, f.parentTaskId) : isNull(task.parentTaskId);

/** The title as a person's language orders it (close to `localeCompare`), cut so that it fits in a cursor. */
const titleOrder = sql`left(${task.title}, 200) collate "und-x-icu"`;

/** Steps read in creation order; tasks as asked, newest change first by default. `sort` goes into the cursor. */
function orderOf(f: BoardFilters) {
  const id = { expr: task.id, type: "uuid" as const };
  const by = (sort: string, expr: SQLWrapper, type: KeyType, direction: "asc" | "desc") => ({
    sort,
    keys: [{ expr, type }, id],
    direction,
  });
  if (f.parentTaskId) return by("steps", task.createdAt, "timestamptz", "asc");
  if (f.sort === "title") return by("title", titleOrder, "text", "asc");
  if (f.sort === "created") return by("created", task.createdAt, "timestamptz", "desc");
  return by("updated", task.updatedAt, "timestamptz", "desc");
}

/** Creation order. Subtasks added in one statement share `createdAt`, and UUID v7 ids grow within a session, so the id breaks the tie. */
const byCreation = (x: Task, y: Task) => +x.createdAt - +y.createdAt || (x.id < y.id ? -1 : 1);

/** Groups a flat list: subtasks go under their parent. A subtask whose parent is not in the list (not visible) is left out. */
export function nestTasks(rows: Task[]): TaskWithSubtasks[] {
  const kids = new Map<string, Task[]>();
  for (const r of rows)
    if (r.parentTaskId) kids.set(r.parentTaskId, [...(kids.get(r.parentTaskId) ?? []), r]);
  return rows
    .filter((r) => !r.parentTaskId)
    .map((r) => ({
      ...r,
      subtasks: (kids.get(r.id) ?? []).sort(byCreation),
    }));
}
type TaskFields = {
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  labels?: string[];
  /** The bot's note on what is done and what comes next (see `task.progress`). */
  progress?: string;
  followUp?: TaskFollowUp;
  followUpReason?: string | null;
  /** When the heartbeat calls the bot back. The store clamps it to the next 7 days. */
  nextCheckAt?: Date | null;
  /** The project the task is filed under; null takes it out. Only the owner sets it, on a top-level task (its steps follow). */
  projectId?: string | null;
};
/** Trusted server values for where a task came from (never request input). */
export type TaskOrigin = {
  botId?: string | null;
  conversationId?: string | null;
  messageId?: string | null;
};
/** A bot needs something from a person. `teamId` is the team through which a person who is not the owner sees the task. */
export type TaskAsk = TaskFields & {
  title: string;
  assigneeUserId: string;
  teamId?: string | null;
  botId?: string | null;
  conversationId?: string | null;
  /** Shown on the assignee's attention card. */
  nextAction?: string;
  /** "none" when another card already tells the person (for example a loop paused for them). */
  attention?: "raise" | "none";
  /** How soon the person needs to see it (`@zetta/core/attention-kinds`). Absent: the kind's default, `today`. */
  urgency?: Urgency;
};

/** A person moved, or deleted, a task a bot asked for. `by` is who did it: the person, or the owner. */
export type PersonTaskEvent =
  | { kind: "status"; task: Task; from: TaskStatus; to: TaskStatus; by: string }
  | { kind: "removed"; task: Task; by: string };

const cardKey = (id: string) => `task:${id}`;
/** The attention card the heartbeat raises when it pauses a followed task (chat/task-heartbeat.ts). */
export const followKey = (id: string) => `task-follow:${id}`;
/** Longer than any mention token (a label of 80 characters, each maybe escaped, plus the link). */
const MENTION_ROOM = 240;

/** A followed task whose bot is to be called back now. */
const followUpDue = (now: Date) =>
  and(
    eq(task.followUp, "auto"),
    isNull(task.parentTaskId),
    inArray(task.status, [...OPEN_STATUSES]),
    isNotNull(task.botId),
    isNotNull(task.conversationId),
    lte(task.nextCheckAt, now),
  );
/** The ticker asks this before the follow-up heartbeat (ticker/units.ts). */
export const followUpWork = (now: Date) => some(task, followUpDue(now));

export function createTaskStore(db: Database) {
  const people = createTeamPeople(db);
  const mine = (a: ActiveActor, id: string) => and(eq(task.id, id), eq(task.ownerUserId, a.userId));
  /** The owner, or the person the task is assigned to while they are still in the team that shares it. */
  const visible = (a: ActiveActor) =>
    or(
      eq(task.ownerUserId, a.userId),
      and(eq(task.assigneeUserId, a.userId), inArray(task.teamId, people.teamIds(a.userId))),
    )!;
  /** Who the task is for, as the board names them. */
  const personFields = {
    assigneeName: user.name,
    assigneeTitle: sql<string>`coalesce(nullif(btrim((select ${userPreference.jobTitle} from ${userPreference} where ${userPreference.ownerUserId} = ${task.assigneeUserId})), ''), (select ${orgPosition.title} from ${orgPosition} where ${orgPosition.seat} = 'person' and ${orgPosition.userId} = ${task.assigneeUserId} order by ${orgPosition.sortOrder}, ${orgPosition.id} limit 1), '')`,
  };
  const withName = () =>
    db
      .select({ ...getTableColumns(task), ...personFields })
      .from(task)
      .leftJoin(user, eq(user.id, task.assigneeUserId));
  /** How far the plan of each of these tasks has come, from the steps the person may see. */
  async function stepCounts(a: ActiveActor, parents: string[]) {
    const rows = parents.length
      ? await db
          .select({
            parent: task.parentTaskId,
            total: sql<number>`count(*)::int`,
            done: sql<number>`(count(*) filter (where ${task.status} = 'done'))::int`,
          })
          .from(task)
          .where(and(inArray(task.parentTaskId, parents), visible(a)))
          .groupBy(task.parentTaskId)
      : [];
    return new Map(rows.map((r) => [r.parent, { done: r.done, total: r.total }]));
  }
  async function get(a: ActiveActor, id: string): Promise<Task> {
    const [row] = await withName().where(and(eq(task.id, id), visible(a)));
    if (!row) throw new AccessError("NOT_FOUND");
    return row;
  }
  /** The owner can ask themselves; anyone else must be a live person of an active team of the owner. */
  async function allowed(owner: ActiveActor, assigneeUserId: string, teamId: string | null) {
    if (assigneeUserId === owner.userId) return true;
    if (!teamId) return false;
    const [own] = await db
      .select({ id: team.id })
      .from(team)
      .where(
        and(eq(team.id, teamId), eq(team.ownerUserId, owner.userId), eq(team.status, "active")),
      );
    return !!own && (await people.isPerson(assigneeUserId, teamId));
  }
  /** Keeps the progress note inside its limit. */
  function cleanFields<T extends TaskFields>(v: T): T {
    return v.progress === undefined ? v : { ...v, progress: v.progress.slice(0, PROGRESS_MAX) };
  }
  /** The parent of a new subtask, if it may have one more: it is the owner's, it is top level and it has room. */
  async function subtaskParent(a: ActiveActor, parentId: string, adding: number) {
    const [parent] = await db.select().from(task).where(mine(a, parentId));
    if (!parent) throw new AccessError("NOT_FOUND");
    if (parent.parentTaskId)
      throw new TaskRuleError(
        "SUBTASK_OF_SUBTASK",
        "A subtask cannot have subtasks: add it to the parent task instead.",
      );
    const [{ n = 0 } = {}] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(task)
      .where(eq(task.parentTaskId, parentId));
    if (n + adding > MAX_SUBTASKS)
      throw new TaskRuleError(
        "TOO_MANY_SUBTASKS",
        `A task has at most ${MAX_SUBTASKS} subtasks; close or remove some first.`,
      );
    return parent;
  }
  /** The project of a new top-level task: the one named (it must be the owner's), else the one its room or bot points to. */
  async function projectOf(a: ActiveActor, asked: string | null | undefined, origin: TaskOrigin) {
    if (asked === null) return null;
    if (asked === undefined) return projectForTask(db, a.userId, origin);
    if (!(await ownedProject(db, a.userId, asked))) throw new AccessError("NOT_FOUND");
    return asked;
  }
  const store = {
    /** Set by the chat service: tells the bot that asked. A failing listener never breaks the write that raised it. */
    onPersonTask: undefined as ((e: PersonTaskEvent) => void) | undefined,
    /** Set by the services: whoever does a task (a bot, or a person who is not the owner) moved it to Blocked. */
    onBlocked: undefined as ((task: Task) => void) | undefined,
    /** Set by the services: the people whose task list changed (the owner, and the assignee of a task for a person), for the live channel. */
    onChange: undefined as ((userIds: string[]) => void) | undefined,
    /**
     * Set by the services (modules/brief/raising.ts): whether a bot may raise an item of this urgency for this person now. A bot that
     * stopped raising everyday items still adds the task; only its card is left out, and the brief carries the task instead.
     */
    mayRaise: undefined as
      | ((userId: string, botId: string, urgency: Urgency) => Promise<boolean>)
      | undefined,
    list: (a: ActiveActor): Promise<Task[]> =>
      withName().where(visible(a)).orderBy(desc(task.updatedAt)),
    /**
     * `list` for the board, a page at a time: the tasks that pass the filters, or with `parentTaskId` the steps of one task. The
     * database cuts each description first, with room to see the end of a mention that straddles the limit; the board grows with
     * every task ever made, and whole descriptions are most of its weight.
     */
    async listPage(
      a: ActiveActor,
      input: BoardFilters & PageInput = {},
    ): Promise<Page<TaskListItem>> {
      const { sort, keys, direction } = orderOf(input);
      const k = keyset(keys, direction, input, sort);
      const { description, ...columns } = getTableColumns(task);
      const page = k.page(
        await db
          .select({
            ...columns,
            ...personFields,
            excerpt: sql<string>`left(${description}, ${TASK_EXCERPT_CHARS + MENTION_ROOM})`,
            cursorKey: k.key,
          })
          .from(task)
          .leftJoin(user, eq(user.id, task.assigneeUserId))
          .where(and(visible(a), level(input), ...boardConditions(db, a.userId, input), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      const steps = await stepCounts(
        a,
        page.items.map((r) => r.id),
      );
      return {
        ...page,
        items: page.items.map((r) => ({
          ...r,
          excerpt: mentionsExcerpt(r.excerpt, TASK_EXCERPT_CHARS),
          subtaskCount: steps.get(r.id) ?? { done: 0, total: 0 },
        })),
      };
    },
    /** What the board counts, which a page cannot: the same filters as `listPage`. */
    async summary(a: ActiveActor, filters: BoardFilters = {}): Promise<TaskBoardSummary> {
      const everything = and(visible(a), level(filters));
      const [all] = await db
        .select({
          total: sql<number>`count(*)::int`,
          open: sql<number>`(count(*) filter (where ${task.status} <> 'done'))::int`,
        })
        .from(task)
        .where(everything);
      const labels = await db
        .selectDistinct({ label: sql<string>`unnest(${task.labels})` })
        .from(task)
        .where(everything);
      // The columns come in the order their first task does in the chosen sort, as grouping the whole list gave.
      const { sort } = orderOf(filters);
      const first =
        sort === "title"
          ? sql`min(${titleOrder})`
          : sort === "created"
            ? sql`max(${task.createdAt}) desc`
            : sql`max(${task.updatedAt}) desc`;
      const groups = await db
        .select({
          status: task.status,
          owner: ownerKey(db, a.userId),
          count: sql<number>`count(*)::int`,
          name: sql<string | null>`max(${user.name})`,
        })
        .from(task)
        .leftJoin(user, eq(user.id, task.assigneeUserId))
        .where(and(everything, ...boardConditions(db, a.userId, filters)))
        .groupBy(sql`1`, sql`2`)
        .orderBy(first);
      const byStatus: TaskBoardSummary["byStatus"] = {};
      const byOwner: Record<string, number> = {};
      const ownerNames: Record<string, string> = {};
      let matching = 0;
      for (const g of groups) {
        matching += g.count;
        byStatus[g.status] = (byStatus[g.status] ?? 0) + g.count;
        byOwner[g.owner] = (byOwner[g.owner] ?? 0) + g.count;
        if (g.owner.startsWith("person:") && g.name) ownerNames[g.owner] = g.name;
      }
      return {
        total: all?.total ?? 0,
        matching,
        open: all?.open ?? 0,
        byStatus,
        byOwner,
        ownerNames,
        labels: labels.map((l) => l.label).sort(),
      };
    },
    get,
    /**
     * A task for the board. With `parentTaskId` it is a subtask: one level only, at most 30 per parent, never followed by itself, and it
     * takes the bot, chat and message of its parent unless `origin` says otherwise.
     */
    async create(
      a: ActiveActor,
      v: TaskFields & { title: string; parentTaskId?: string },
      origin: TaskOrigin = {},
    ) {
      const { parentTaskId, ...fields } = v;
      if (!parentTaskId) {
        const projectId = await projectOf(a, fields.projectId, origin);
        const [row] = await db
          .insert(task)
          .values({ ownerUserId: a.userId, ...cleanFields(fields), ...origin, projectId })
          .returning();
        changed(row!);
        return row!;
      }
      const parent = await subtaskParent(a, parentTaskId, 1);
      const [row] = await db
        .insert(task)
        .values({
          ownerUserId: a.userId,
          ...cleanFields(fields),
          followUp: "off",
          nextCheckAt: null,
          parentTaskId,
          projectId: parent.projectId,
          botId: origin.botId ?? parent.botId,
          conversationId: origin.conversationId ?? parent.conversationId,
          messageId: origin.messageId ?? parent.messageId,
        })
        .returning();
      await db.update(task).set({ updatedAt: new Date() }).where(eq(task.id, parentTaskId));
      changed(row!);
      return row!;
    },
    /** A task and its plan in one write: the parent first, then one subtask per title, all in the parent's chat. */
    async createWithSubtasks(
      a: ActiveActor,
      v: TaskFields & { title: string },
      subtasks: string[],
      origin: TaskOrigin = {},
    ) {
      if (subtasks.length > MAX_SUBTASKS_PER_ADD)
        throw new TaskRuleError(
          "TOO_MANY_SUBTASKS",
          `At most ${MAX_SUBTASKS_PER_ADD} subtasks in one add; group the rest into bigger steps.`,
        );
      const projectId = await projectOf(a, v.projectId, origin);
      const saved = await db.transaction(async (tx) => {
        const [parent] = await tx
          .insert(task)
          .values({ ownerUserId: a.userId, ...cleanFields(v), ...origin, projectId })
          .returning();
        const children = subtasks.length
          ? await tx
              .insert(task)
              .values(
                subtasks.map((title) => ({
                  ownerUserId: a.userId,
                  title,
                  followUp: "off" as const,
                  parentTaskId: parent!.id,
                  projectId: parent!.projectId,
                  botId: parent!.botId,
                  conversationId: parent!.conversationId,
                  messageId: parent!.messageId,
                })),
              )
              .returning()
          : [];
        return { task: parent!, subtasks: children };
      });
      changed(saved.task);
      return saved;
    },
    /**
     * A bot needs something from a person, so the person gets a task and a card that links to it. Asking again for the same
     * thing (same person, bot, chat and title) updates the open task instead of adding another one.
     */
    async ask(owner: ActiveActor, v: TaskAsk) {
      const { assigneeUserId, botId = null, conversationId = null, nextAction = "", ...rest } = v;
      const { attention = "raise", urgency = "today", teamId: asked = null, ...fields } = rest;
      const teamId = assigneeUserId === owner.userId ? null : asked;
      if (!(await allowed(owner, assigneeUserId, teamId))) throw new AccessError("ACCESS_DENIED");
      const projectId = await projectOf(owner, fields.projectId, { botId, conversationId });
      const [open] = await db
        .select({ id: task.id })
        .from(task)
        .where(
          and(
            eq(task.ownerUserId, owner.userId),
            eq(task.assignee, "person"),
            eq(task.assigneeUserId, assigneeUserId),
            eq(task.title, fields.title),
            sql`${task.botId} is not distinct from ${botId}`,
            sql`${task.conversationId} is not distinct from ${conversationId}`,
            ne(task.status, "done"),
          ),
        )
        .limit(1);
      const [row] = open
        ? await db
            .update(task)
            // Asking again keeps the project the task is already filed under: the owner may have moved it.
            .set({
              ...fields,
              projectId: undefined,
              teamId,
              status: "backlog",
              updatedAt: new Date(),
            })
            .where(eq(task.id, open.id))
            .returning()
        : await db
            .insert(task)
            .values({
              ownerUserId: owner.userId,
              ...fields,
              projectId,
              assignee: "person",
              assigneeUserId,
              teamId,
              botId,
              conversationId,
            })
            .returning();
      changed(row!);
      const quiet =
        botId && store.mayRaise ? !(await store.mayRaise(assigneeUserId, botId, urgency)) : false;
      if (attention === "raise" && !quiet)
        await raiseAttention(db, assigneeUserId, {
          kind: "task_ask",
          urgency,
          subjectId: row!.id,
          botId,
          title: row!.title,
          detail: row!.description,
          nextAction,
          resultLink: `/tasks/${row!.id}`,
          // No bot means the owner asked the person themselves (the project page).
          source: botId ? "bot" : "manual",
          sourceKey: cardKey(row!.id),
        });
      return row!;
    },
    /**
     * The owner changes anything; a person the task is assigned to changes only its status. A status change on a task a bot asked for
     * is reported to `onPersonTask`, except when the bot made it (`by: "bot"`): the bot does not wake itself.
     */
    /** `by`: a bot's own change, or a `/done` the person typed; neither wakes anyone about the person's click. */
    async update(a: ActiveActor, id: string, v: TaskFields, opts: { by?: "bot" | "command" } = {}) {
      const current = await get(a, id);
      // The person a task is assigned to moves it, and may say where it stands in the same change ("blocked: waiting for the text").
      if (
        current.ownerUserId !== a.userId &&
        Object.entries(v).some(
          ([key, value]) => key !== "status" && key !== "progress" && value !== undefined,
        )
      )
        throw new AccessError("ACCESS_DENIED");
      const patch: Partial<typeof task.$inferInsert> = { ...cleanFields(v), updatedAt: new Date() };
      const now = Date.now();
      const status = v.status ?? current.status;
      const follow = v.followUp ?? current.followUp;
      if (current.parentTaskId && ((v.followUp && v.followUp !== "off") || v.nextCheckAt))
        throw new TaskRuleError(
          "SUBTASK_FOLLOW_UP",
          "Only the parent task is followed: set followUp or checkAt on the parent.",
        );
      if (v.projectId !== undefined && v.projectId !== current.projectId) {
        if (current.parentTaskId)
          throw new TaskRuleError(
            "SUBTASK_PROJECT",
            "A step follows its task: move the task to the project instead.",
          );
        if (v.projectId && !(await ownedProject(db, a.userId, v.projectId)))
          throw new AccessError("NOT_FOUND");
      }
      if (v.nextCheckAt) {
        if (+v.nextCheckAt > now + MAX_CHECK_AHEAD_MS)
          throw new TaskRuleError("BAD_CHECK_TIME", "checkAt can be at most 7 days from now.");
        patch.nextCheckAt = new Date(Math.max(+v.nextCheckAt, now));
      }
      if (v.status === "done" && !current.parentTaskId) {
        const open = await db
          .select({ title: task.title })
          .from(task)
          .where(and(eq(task.parentTaskId, id), ne(task.status, "done")));
        if (open.length)
          throw new TaskRuleError(
            "OPEN_SUBTASKS",
            `Subtasks still open: ${open.map((x) => `“${x.title}”`).join(", ")}. Finish them, or remove the ones that no longer apply, before closing the task.`,
          );
        // A finished task is not followed: reopening it starts a new follow-up on purpose.
        Object.assign(patch, { followUp: "off", nextCheckAt: null, followUpReason: null });
      } else if (v.followUp === "auto") {
        // Following again (the bot asked, or the user pressed Resume): the counters start over. A task that hit the check cap starts its checks over too.
        Object.assign(patch, { stalls: 0, failures: 0, followUpReason: null });
        if (current.followUp === "paused") patch.checks = 0;
      } else if (v.followUp === "off") {
        Object.assign(patch, { nextCheckAt: null });
        if (v.followUpReason === undefined) patch.followUpReason = null;
      }
      // Following a task that is (again) open work: the first check waits for a quiet chat.
      if (
        follow === "auto" &&
        isOpen(status) &&
        patch.nextCheckAt === undefined &&
        (!current.nextCheckAt || v.followUp === "auto" || !isOpen(current.status))
      )
        patch.nextCheckAt = new Date(now + QUIET_MS);
      const [row] = await db
        .update(task)
        .set(patch)
        .where(and(eq(task.id, id), visible(a)))
        .returning();
      if (!row) throw new AccessError("NOT_FOUND");
      if (v.projectId !== undefined && v.projectId !== current.projectId)
        await db.update(task).set({ projectId: v.projectId }).where(eq(task.parentTaskId, id));
      if (row.parentTaskId) {
        // A step that starts or ends is work in progress: the task above it leaves the backlog (a blocked or review task stays where it is).
        const started = v.status === "in_progress" || v.status === "done";
        await db
          .update(task)
          .set({
            updatedAt: new Date(),
            ...(started
              ? {
                  status: sql`case when ${task.status} = 'backlog' then 'in_progress' else ${task.status} end`,
                }
              : {}),
          })
          .where(eq(task.id, row.parentTaskId));
      }
      if (v.status === "done" && row.assigneeUserId)
        await closeAttentionKey(db, row.assigneeUserId, cardKey(id), "resolved");
      // "A bot stopped before finishing a task" is answered once the follow-up goes on, is turned off or the task is done.
      if (v.followUp === "auto" || v.followUp === "off" || v.status === "done")
        await closeAttentionKey(db, row.ownerUserId, followKey(id), "resolved");
      const saved = await get(a, id);
      // A routine can start when a task is finished (the task itself, not one of its steps).
      if (v.status === "done" && current.status !== "done" && !saved.parentTaskId)
        publishAppEvent({
          name: "task.done",
          workspaceId: saved.workspaceId,
          ownerUserId: saved.ownerUserId,
          subjectId: saved.id,
          botId: saved.botId ?? null,
          routineId: null,
          data: { taskId: saved.id, title: saved.title, botId: saved.botId ?? null },
        });
      if (
        current.assignee === "person" &&
        v.status !== undefined &&
        v.status !== current.status &&
        opts.by === undefined
      )
        notify({ kind: "status", task: saved, from: current.status, to: v.status, by: a.userId });
      // Whoever does the task said it cannot go on: the owner hears about it. The owner blocking their own task tells nobody.
      if (
        v.status === "blocked" &&
        current.status !== "blocked" &&
        !saved.parentTaskId &&
        (opts.by === "bot" || a.userId !== saved.ownerUserId)
      )
        try {
          store.onBlocked?.(saved);
        } catch {
          // The write already happened: telling the owner is best effort.
        }
      changed(saved);
      return saved;
    },
    /**
     * The owner gives a task to somebody else. To a bot: the task becomes that bot's, in the chat named, and is followed until done. To
     * a person: it becomes a task for them, with a card in their Inbox. The steps go with the task, and what the old worker was asked
     * (their card, the bot's follow-up) ends.
     */
    async reassign(
      a: ActiveActor,
      id: string,
      to:
        | { kind: "bot"; botId: string; conversationId: string }
        | { kind: "person"; userId: string; teamId: string | null },
    ) {
      const [current] = await db.select().from(task).where(mine(a, id));
      if (!current) throw new AccessError("NOT_FOUND");
      if (current.parentTaskId)
        throw new TaskRuleError(
          "SUBTASK_REASSIGN",
          "A step follows its task: give the task to someone else instead.",
        );
      if (to.kind === "person" && !(await allowed(a, to.userId, to.teamId)))
        throw new AccessError("ACCESS_DENIED");
      // A task that was waiting (blocked, in review) starts over with its new worker.
      const status = isOpen(current.status) ? current.status : "backlog";
      const worker =
        to.kind === "bot"
          ? {
              assignee: "bot" as const,
              assigneeUserId: null,
              teamId: null,
              botId: to.botId,
              conversationId: to.conversationId,
              followUp: "auto" as const,
              nextCheckAt: new Date(Date.now() + QUIET_MS),
            }
          : {
              assignee: "person" as const,
              assigneeUserId: to.userId,
              teamId: to.userId === a.userId ? null : to.teamId,
              botId: null,
              followUp: "off" as const,
              nextCheckAt: null,
            };
      await db
        .update(task)
        .set({
          ...worker,
          status,
          checks: 0,
          stalls: 0,
          failures: 0,
          followUpReason: null,
          ownerInstance: null,
          updatedAt: new Date(),
        })
        .where(mine(a, id));
      if (to.kind === "bot")
        await db
          .update(task)
          .set({ botId: to.botId, conversationId: to.conversationId })
          .where(eq(task.parentTaskId, id));
      if (
        current.assigneeUserId &&
        current.assigneeUserId !== (to.kind === "person" ? to.userId : "")
      )
        await closeAttentionKey(db, current.assigneeUserId, cardKey(id), "cancelled");
      await closeAttentionKey(db, current.ownerUserId, followKey(id), "resolved");
      const saved = await get(a, id);
      if (to.kind === "person")
        await raiseAttention(db, to.userId, {
          kind: "task_ask",
          subjectId: id,
          title: saved.title,
          detail: saved.description,
          resultLink: `/tasks/${id}`,
          source: "manual",
          sourceKey: cardKey(id),
        });
      changed(saved);
      if (current.assigneeUserId)
        changed({ ownerUserId: current.assigneeUserId, assigneeUserId: null });
      return saved;
    },
    /** The subtasks of a task, oldest first. */
    subtasks: (a: ActiveActor, parentId: string): Promise<Task[]> =>
      withName()
        .where(and(eq(task.parentTaskId, parentId), visible(a)))
        .orderBy(asc(task.createdAt), asc(task.id)),
    // ---- The follow-up heartbeat (chat/task-heartbeat.ts). These run as the server, never as a request. ----
    /** Followed top-level tasks whose next check has come. The heartbeat still checks the chat and the owner before it acts. */
    due(now = new Date()) {
      return db
        .select()
        .from(task)
        .where(followUpDue(now))
        .orderBy(asc(task.nextCheckAt))
        .limit(50);
    },
    /** The open tasks this bot follows in this chat (what a checkpoint tells it to save its place in). */
    followedBy(botId: string, conversationId: string) {
      return db
        .select({ id: task.id, title: task.title })
        .from(task)
        .where(
          and(
            eq(task.botId, botId),
            eq(task.conversationId, conversationId),
            eq(task.followUp, "auto"),
            isNull(task.parentTaskId),
            inArray(task.status, [...OPEN_STATUSES]),
          ),
        )
        .limit(5);
    },
    /** The user's words that started a bot task: the message it is linked to (empty when it has none). */
    async requestOf(t: { messageId: string | null }) {
      if (!t.messageId) return "";
      const [m] = await db
        .select({ content: message.content })
        .from(message)
        .where(eq(message.id, t.messageId));
      return (m?.content ?? "").slice(0, 4000);
    },
    /** A task as the heartbeat reads it, with its steps, whatever its owner (the server acts for the owner). */
    async plan(id: string) {
      const [row] = await db.select().from(task).where(eq(task.id, id));
      if (!row) return undefined;
      const steps = await db
        .select()
        .from(task)
        .where(eq(task.parentTaskId, id))
        .orderBy(asc(task.createdAt), asc(task.id));
      return { task: row, steps };
    },
    /** A check is about to work on a task that still sits in the backlog: it is work in progress now. */
    async start(id: string) {
      const [row] = await db
        .update(task)
        .set({ status: "in_progress", updatedAt: new Date() })
        .where(and(eq(task.id, id), eq(task.status, "backlog")))
        .returning();
      if (row) changed(row);
    },
    /**
     * Takes the lease of a followed task: the one instance that checks it. It succeeds when nobody holds it, this instance holds it or the
     * holder is dead. Without a registered instance (tests) there is one driver, so it always succeeds.
     */
    async claim(id: string) {
      const me = instanceId();
      if (!me) return true;
      const rows = await db
        .update(task)
        .set({ ownerInstance: me })
        .where(
          and(
            eq(task.id, id),
            eq(task.followUp, "auto"),
            or(eq(task.ownerInstance, me), recoverable(task.ownerInstance, { unowned: true })),
          ),
        )
        .returning({ id: task.id });
      return rows.length > 0;
    },
    async release(id: string) {
      const me = instanceId();
      if (!me) return;
      await db
        .update(task)
        .set({ ownerInstance: null })
        .where(and(eq(task.id, id), eq(task.ownerInstance, me)));
    },
    /** Moves the next check without counting it (the chat is busy, a loop covers the bot, the agents are paused). */
    async postpone(id: string, ms: number) {
      await db
        .update(task)
        .set({ nextCheckAt: new Date(Date.now() + ms) })
        .where(and(eq(task.id, id), eq(task.followUp, "auto")));
    },
    /** What a check leaves on the task: the counters, when to look again and, while it retries, why. Does not touch `updatedAt`. */
    async finishCheck(
      id: string,
      patch: {
        checks: number;
        stalls: number;
        failures: number;
        nextCheckAt: Date | null;
        followUpReason: string | null;
      },
    ) {
      await db
        .update(task)
        .set(patch)
        .where(and(eq(task.id, id), eq(task.followUp, "auto")));
    },
    /** The server stops following a task (no progress, failures, the cap, the user pressed Stop). The reason shows on the task. */
    async pauseFollowUp(id: string, reason: string) {
      const [row] = await db
        .update(task)
        .set({
          followUp: "paused",
          followUpReason: reason,
          nextCheckAt: null,
          updatedAt: new Date(),
        })
        .where(and(eq(task.id, id), eq(task.followUp, "auto")))
        .returning();
      if (row) changed(row);
      return row;
    },
    /** The user pressed Stop in a chat: everything its bot follows there pauses. */
    async pauseFollowUps(
      ownerUserId: string,
      botId: string,
      conversationId: string,
      reason: string,
    ) {
      const rows = await db
        .update(task)
        .set({
          followUp: "paused",
          followUpReason: reason,
          nextCheckAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(task.ownerUserId, ownerUserId),
            eq(task.botId, botId),
            eq(task.conversationId, conversationId),
            eq(task.followUp, "auto"),
            isNull(task.parentTaskId),
          ),
        )
        .returning({ id: task.id });
      if (rows.length) changed({ ownerUserId, assigneeUserId: null });
      return rows;
    },
    /** A turn of this bot in this chat just ended: its followed tasks wait for the chat to be quiet before the next check. */
    async quiet(ownerUserId: string, botId: string, conversationId: string) {
      const until = new Date(Date.now() + QUIET_MS);
      await db
        .update(task)
        .set({ nextCheckAt: until })
        .where(
          and(
            eq(task.ownerUserId, ownerUserId),
            eq(task.botId, botId),
            eq(task.conversationId, conversationId),
            eq(task.followUp, "auto"),
            isNull(task.parentTaskId),
            inArray(task.status, [...OPEN_STATUSES]),
            or(isNull(task.nextCheckAt), sql`${task.nextCheckAt} < ${until}`),
          ),
        );
    },
    async remove(a: ActiveActor, id: string) {
      const [row] = await db.delete(task).where(mine(a, id)).returning();
      if (!row) throw new AccessError("NOT_FOUND");
      if (row.assigneeUserId)
        await closeAttentionKey(db, row.assigneeUserId, cardKey(id), "cancelled");
      if (row.assignee === "person")
        notify({
          kind: "removed",
          task: { ...row, assigneeName: null, assigneeTitle: "" },
          by: a.userId,
        });
      changed(row);
      return row;
    },
  };
  function changed(row: { ownerUserId: string; assigneeUserId: string | null }) {
    try {
      store.onChange?.([...new Set([row.ownerUserId, row.assigneeUserId ?? row.ownerUserId])]);
    } catch {
      // The write already happened: refreshing the pages is best effort.
    }
  }
  function notify(e: PersonTaskEvent) {
    try {
      store.onPersonTask?.(e);
    } catch {
      // The write already happened: telling the bot is best effort.
    }
  }
  return store;
}
export type TaskStore = ReturnType<typeof createTaskStore>;

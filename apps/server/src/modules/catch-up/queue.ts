import { ACTIONS, QUEUE_KINDS, type DecisionKind } from "@zetta/core/attention-kinds";
import type {
  CatchUpCardItem,
  CatchUpContext,
  CatchUpItem,
  CatchUpProposalItem,
  CatchUpSummary,
} from "@zetta/core/catch-up";
import type { Database } from "@zetta/db";
import { and, asc, desc, eq, inArray, or, sql } from "@zetta/db/query";
import { agendaSync } from "@zetta/db/schema/agenda";
import { goalLoop, message } from "@zetta/db/schema/chat";
import { discussion } from "@zetta/db/schema/discussions";
import {
  attentionItem,
  type configProposal,
  routine,
  routineTrigger,
  workflow,
  workflowRun,
} from "@zetta/db/schema/features";
import { inboundRoute } from "@zetta/db/schema/inbound";
import { knowledgeSource } from "@zetta/db/schema/knowledge";
import { memoryItem, memorySuggestion } from "@zetta/db/schema/memory";
import { task } from "@zetta/db/schema/tasks";
import { cutText } from "../chat/describe-args";
import { pauseOf, pauseStatus } from "../chat/run-pause";
import { parseApprovalSubject } from "../devices/owner-channel";
import type { ActiveActor } from "../identity/access";
import { closeAttentionIds } from "../features/attention";
import type { WorkActions } from "../work/actions";

/** The last run of each workflow: one probe of `workflow_run_idx` per workflow, so a long run history costs nothing. */
function lastRuns(db: Database, userId: string, workflowIds: string[]) {
  const last = db
    .select({ status: workflowRun.status })
    .from(workflowRun)
    .where(and(eq(workflowRun.workflowId, workflow.id), eq(workflowRun.ownerUserId, userId)))
    .orderBy(desc(workflowRun.createdAt))
    .limit(1)
    .as("last_run");
  return db
    .select({ workflowId: workflow.id, status: last.status })
    .from(workflow)
    .innerJoinLateral(last, sql`true`)
    .where(inArray(workflow.id, workflowIds));
}

export type ProposalRow = typeof configProposal.$inferSelect & { confirm: string };
/** What the queue asks of the computers connected to this server: whether a request still waits there. */
export type DeviceApprovalsView = { isOpen(deviceId: string, approvalId: string): boolean };
export type CatchUpDeps = {
  db: Database;
  /** `chat.listProposals`: pending, unexpired approvals, oldest first. */
  listProposals: (actor: ActiveActor, botId?: string) => Promise<ProposalRow[]>;
  /** What each work card shows (the task, who does it, the next steps). Without it a work card shows its text only. */
  work?: Pick<WorkActions, "views">;
  /** Whether a request shown by a computer still waits there. Without it a `device_approval` card is never needed. */
  deviceApprovals?: DeviceApprovalsView;
};

type CardRow = typeof attentionItem.$inferSelect;
/** `needed: false` means the thing the card was about no longer waits for the person, so the card is closed. */
type Verdict = { needed: true; context: CatchUpContext } | { needed: false };

type SuggestionView = NonNullable<CatchUpContext["suggestion"]>;
/** How much of the suggested text a card shows: the rest is named ("… N more characters"), never dropped silently. */
const SUGGESTION_SHOWN = 4000;

/** Every field an accept writes, as the person reads it, and the `createdAt` the accept must name (see `memory.decide`). */
const showSuggestion = (s: {
  title: string;
  howto: string;
  tags: readonly string[];
  content: string;
  createdAt: Date;
}): SuggestionView => ({
  text: cutText(
    `Title: ${s.title}\nHow to use: ${s.howto || "(none)"}\nTags: ${s.tags.join(", ") || "(none)"}\n\n${s.content}`,
    SUGGESTION_SHOWN,
  ),
  seen: s.createdAt.toISOString(),
});

const NEEDED: Verdict = { needed: true, context: {} };
const GONE: Verdict = { needed: false };
const need = (context: CatchUpContext): Verdict => ({ needed: true, context });

/** A room that can still take a turn. Resolved and cancelled rooms are over. */
const ACTIVE_ROOM = ["open", "paused", "stalled"];
const OPEN_TASK = ["backlog", "in_progress"];
/** How many cards are looked at together: it bounds the size of each query, not how many cards the queue holds. */
const BATCH = 200;
const batches = <T>(all: readonly T[]) =>
  Array.from({ length: Math.ceil(all.length / BATCH) }, (_, i) =>
    all.slice(i * BATCH, (i + 1) * BATCH),
  );

const SYNC_AUTH_KEYS = ["knowledge-sync:auth", "agenda-sync:auth"];

const subjects = (rows: readonly CardRow[], kinds: readonly DecisionKind[]) => [
  ...new Set(
    rows
      .filter((r) => kinds.includes(r.kind as DecisionKind) && r.subjectId)
      .map((r) => r.subjectId!),
  ),
];

/**
 * Reads what each card is about, in one query per kind of subject (never one per card), and says whether the person is still
 * needed. A card whose subject is gone, or already moved on, is not a decision any more.
 */
export async function judge(
  db: Database,
  userId: string,
  rows: readonly CardRow[],
  deviceApprovals?: DeviceApprovalsView,
) {
  const taskIds = subjects(rows, [
    "task_ask",
    "task_follow",
    "work_stuck",
    "work_blocked",
    "work_drift",
    "work_checkin",
    "work_nudge",
  ]);
  const loopIds = subjects(rows, ["loop_paused"]);
  const roomIds = subjects(rows, [
    "room_stuck",
    "room_failed",
    "room_interrupted",
    "permission_request",
  ]);
  const routineIds = subjects(rows, ["routine_failed", "routine_blocked", "routine_interrupted"]);
  const triggerIds = subjects(rows, ["trigger_failing"]);
  const workflowIds = subjects(rows, ["workflow_failed", "workflow_interrupted"]);
  const routeIds = subjects(rows, ["inbound_stopped", "connection_lost"]);
  const pageIds = subjects(rows, ["memory_suggestion"]);
  const pausedIds = subjects(rows, ["run_paused"]);
  const hasSyncAuth = rows.some((r) => r.sourceKey && SYNC_AUTH_KEYS.includes(r.sourceKey));

  const [
    tasks,
    loops,
    rooms,
    routines,
    triggers,
    workflows,
    runs,
    routes,
    pages,
    suggestions,
    google,
    paused,
  ] = await Promise.all([
    taskIds.length
      ? db
          .select({
            id: task.id,
            title: task.title,
            status: task.status,
            followUp: task.followUp,
            updatedAt: task.updatedAt,
          })
          .from(task)
          .where(
            and(
              inArray(task.id, taskIds),
              or(eq(task.ownerUserId, userId), eq(task.assigneeUserId, userId)),
            ),
          )
      : [],
    loopIds.length
      ? db
          .select({
            id: goalLoop.id,
            goal: goalLoop.goal,
            status: goalLoop.status,
            reason: goalLoop.reason,
          })
          .from(goalLoop)
          .where(and(inArray(goalLoop.id, loopIds), eq(goalLoop.ownerUserId, userId)))
      : [],
    roomIds.length
      ? db
          .select({ id: discussion.id, title: discussion.title, status: discussion.status })
          .from(discussion)
          .where(and(inArray(discussion.id, roomIds), eq(discussion.ownerUserId, userId)))
      : [],
    routineIds.length
      ? db
          .select({
            id: routine.id,
            title: routine.title,
            status: routine.status,
            paused: routine.paused,
            archived: routine.archived,
            reason: routine.statusReason,
          })
          .from(routine)
          .where(and(inArray(routine.id, routineIds), eq(routine.ownerUserId, userId)))
      : [],
    triggerIds.length
      ? db
          .select({
            id: routineTrigger.id,
            status: routineTrigger.status,
            reason: routineTrigger.statusReason,
            routine: routine.title,
          })
          .from(routineTrigger)
          .innerJoin(routine, eq(routine.id, routineTrigger.routineId))
          .where(
            and(inArray(routineTrigger.id, triggerIds), eq(routineTrigger.ownerUserId, userId)),
          )
      : [],
    workflowIds.length
      ? db
          .select({ id: workflow.id, name: workflow.name })
          .from(workflow)
          .where(and(inArray(workflow.id, workflowIds), eq(workflow.ownerUserId, userId)))
      : [],
    workflowIds.length ? lastRuns(db, userId, workflowIds) : [],
    routeIds.length
      ? db
          .select({
            id: inboundRoute.id,
            pluginId: inboundRoute.pluginId,
            enabled: inboundRoute.enabled,
            lastError: inboundRoute.lastError,
          })
          .from(inboundRoute)
          .where(and(inArray(inboundRoute.id, routeIds), eq(inboundRoute.ownerUserId, userId)))
      : [],
    pageIds.length
      ? db
          .select({ id: memoryItem.id, title: memoryItem.title, status: memoryItem.status })
          .from(memoryItem)
          .where(and(inArray(memoryItem.id, pageIds), eq(memoryItem.ownerUserId, userId)))
      : [],
    pageIds.length
      ? db
          .select({
            pageId: memorySuggestion.pageId,
            reason: memorySuggestion.reason,
            title: memorySuggestion.title,
            howto: memorySuggestion.howto,
            tags: memorySuggestion.tags,
            content: memorySuggestion.content,
            createdAt: memorySuggestion.createdAt,
          })
          .from(memorySuggestion)
          .where(
            and(
              inArray(memorySuggestion.pageId, pageIds),
              eq(memorySuggestion.pageOwnerUserId, userId),
              eq(memorySuggestion.status, "open"),
            ),
          )
          .orderBy(desc(memorySuggestion.createdAt))
      : [],
    // Reconnect cards for Google carry no subject: ask the two sources they come from.
    hasSyncAuth
      ? Promise.all([
          db
            .select({ id: knowledgeSource.id })
            .from(knowledgeSource)
            .where(
              and(
                eq(knowledgeSource.ownerUserId, userId),
                eq(knowledgeSource.status, "needs_auth"),
              ),
            )
            .limit(1),
          db
            .select({ id: agendaSync.id, error: agendaSync.lastError })
            .from(agendaSync)
            .where(and(eq(agendaSync.ownerUserId, userId), eq(agendaSync.enabled, true)))
            .limit(1),
        ])
      : [[], []],
    pausedIds.length
      ? db
          .select({ id: message.id, meta: message.meta })
          .from(message)
          .where(and(inArray(message.id, pausedIds), eq(message.ownerUserId, userId)))
      : [],
  ]);

  const taskBy = new Map(tasks.map((t) => [t.id, t]));
  const loopBy = new Map(loops.map((l) => [l.id, l]));
  const roomBy = new Map(rooms.map((r) => [r.id, r]));
  const routineBy = new Map(routines.map((r) => [r.id, r]));
  const triggerBy = new Map(triggers.map((t) => [t.id, t]));
  const workflowBy = new Map(workflows.map((w) => [w.id, w]));
  const latestRun = new Map(runs.map((r) => [r.workflowId, r.status]));
  const routeBy = new Map(routes.map((r) => [r.id, r]));
  const pageBy = new Map(pages.map((p) => [p.id, p]));
  const pauseBy = new Map(paused.map((m) => [m.id, pauseOf(m.meta)]));
  const waiting = new Map<string, { n: number; reason: string; suggestion: SuggestionView }>();
  for (const s of suggestions) {
    // Newest first: the first row of a page is the one shown, the rest only count.
    const seen = waiting.get(s.pageId);
    if (seen) seen.n += 1;
    else waiting.set(s.pageId, { n: 1, reason: s.reason, suggestion: showSuggestion(s) });
  }
  const [knowledgeAuth, agendaAuth] = google as [{ id: string }[], { id: string; error: string }[]];

  const verdict = (r: CardRow): Verdict => {
    const id = r.subjectId;
    switch (r.kind as DecisionKind) {
      case "task_ask": {
        const t = id ? taskBy.get(id) : undefined;
        if (!id) return NEEDED;
        return t && t.status !== "done" ? need({ subject: t.title, status: t.status }) : GONE;
      }
      case "task_follow": {
        const t = id ? taskBy.get(id) : undefined;
        if (!id) return NEEDED;
        return t && t.followUp === "paused" && OPEN_TASK.includes(t.status)
          ? need({ subject: t.title, status: "follow-up paused" })
          : GONE;
      }
      case "loop_paused": {
        const l = id ? loopBy.get(id) : undefined;
        if (!id) return NEEDED;
        return l && l.status === "paused"
          ? need({
              subject: l.goal.slice(0, 200),
              status: "paused",
              extra: (l.reason ?? "").slice(0, 300),
            })
          : GONE;
      }
      case "room_stuck":
      case "room_failed":
      case "room_interrupted":
      case "permission_request": {
        const room = id ? roomBy.get(id) : undefined;
        if (!id) return NEEDED;
        return room && ACTIVE_ROOM.includes(room.status)
          ? need({ subject: room.title, status: room.status })
          : GONE;
      }
      case "routine_failed":
      case "routine_blocked":
      case "routine_interrupted": {
        const x = id ? routineBy.get(id) : undefined;
        if (!id) return NEEDED;
        if (!x || x.archived) return GONE;
        const waits =
          r.kind === "routine_failed"
            ? x.status === "failed" || x.status === "blocked"
            : r.kind === "routine_blocked"
              ? x.paused && x.status === "blocked"
              : x.status === "interrupted";
        return waits
          ? need({ subject: x.title, status: x.status, extra: (x.reason ?? "").slice(0, 300) })
          : GONE;
      }
      case "trigger_failing": {
        const t = id ? triggerBy.get(id) : undefined;
        if (!id) return NEEDED;
        return t && t.status === "failing"
          ? need({ subject: t.routine, status: "failing", extra: (t.reason ?? "").slice(0, 300) })
          : GONE;
      }
      case "workflow_failed":
      case "workflow_interrupted": {
        const w = id ? workflowBy.get(id) : undefined;
        if (!id) return NEEDED;
        const last = latestRun.get(id);
        const want = r.kind === "workflow_failed" ? "failed" : "interrupted";
        return w && last === want ? need({ subject: w.name, status: want }) : GONE;
      }
      case "inbound_stopped": {
        const route = id ? routeBy.get(id) : undefined;
        if (!id) return NEEDED;
        return route && !route.enabled
          ? need({ plugin: route.pluginId, status: "turned off" })
          : GONE;
      }
      case "connection_lost": {
        if (r.sourceKey === "knowledge-sync:auth")
          return knowledgeAuth.length > 0 ? need({ plugin: "google" }) : GONE;
        if (r.sourceKey === "agenda-sync:auth")
          return agendaAuth.some((a) => a.error !== "") ? need({ plugin: "google" }) : GONE;
        const route = id ? routeBy.get(id) : undefined;
        if (!id) return NEEDED;
        return route && route.enabled && route.lastError !== ""
          ? need({
              plugin: route.pluginId,
              status: "needs sign-in",
              extra: route.lastError.slice(0, 300),
            })
          : GONE;
      }
      case "memory_suggestion": {
        const p = id ? pageBy.get(id) : undefined;
        if (!id) return NEEDED;
        const w = waiting.get(id);
        return p && p.status !== "archived" && w
          ? need({
              subject: p.title,
              pending: w.n,
              extra: w.reason.slice(0, 300),
              suggestion: w.suggestion,
            })
          : GONE;
      }
      // A stopped or quiet task needs the manager until it moves again: any change after the card answers it.
      case "work_stuck":
      case "work_drift": {
        const t = id ? taskBy.get(id) : undefined;
        if (!t || t.status === "done") return GONE;
        return t.followUp === "paused" || +t.updatedAt <= +r.updatedAt
          ? need({ subject: t.title, status: t.status })
          : GONE;
      }
      case "work_blocked": {
        const t = id ? taskBy.get(id) : undefined;
        return t?.status === "blocked" ? need({ subject: t.title, status: t.status }) : GONE;
      }
      // "Still working on this?" is answered by any change to the task, too.
      case "work_checkin": {
        const t = id ? taskBy.get(id) : undefined;
        return t && OPEN_TASK.includes(t.status) && +t.updatedAt <= +r.updatedAt
          ? need({ subject: t.title, status: t.status })
          : GONE;
      }
      case "work_nudge": {
        const t = id ? taskBy.get(id) : undefined;
        return t && t.status !== "done" ? need({ subject: t.title, status: t.status }) : GONE;
      }
      // A request that was answered at the computer, refused by its own timeout, or whose computer went away is not a decision any more.
      case "device_approval": {
        const ref = parseApprovalSubject(id);
        return ref && deviceApprovals?.isOpen(ref.deviceId, ref.approvalId) ? NEEDED : GONE;
      }
      // A paused run waits until it is answered, here or anywhere else. The card says how far it got and which limit stopped it.
      case "run_paused": {
        const p = id ? pauseBy.get(id) : undefined;
        return p?.answer === "pending" ? need({ status: pauseStatus(p.reason, p.steps) }) : GONE;
      }
      // Nothing to read for these: they stay until the person acts or dismisses them.
      default:
        return NEEDED;
    }
  };

  return new Map(rows.map((r) => [r.id, verdict(r)]));
}

const time = (d: Date | string) => new Date(d).getTime();

/**
 * Everything waiting for a decision: pending approvals plus the decision cards that still need the person. Cards whose subject no longer
 * waits are closed here (so the badge and the list can never disagree). Approvals that expire soonest come first, then oldest first;
 * `sort: "recent"` puts the newest first (desktop alerts read what just arrived). Every card is read: the count of the badge is the
 * length of this queue. `details: "none"` leaves out what only a drawn card shows.
 */
export async function buildQueue(
  { db, listProposals, work, deviceApprovals }: CatchUpDeps,
  actor: ActiveActor,
  opts: { botId?: string; sort?: "recent" | undefined; details?: "none" } = {},
): Promise<CatchUpItem<ProposalRow>[]> {
  const age = opts.sort === "recent" ? desc : asc;
  const [proposals, rows] = await Promise.all([
    listProposals(actor, opts.botId),
    db
      .select()
      .from(attentionItem)
      .where(
        and(
          eq(attentionItem.ownerUserId, actor.userId),
          inArray(attentionItem.status, ["open", "acknowledged"]),
          inArray(attentionItem.kind, [...QUEUE_KINDS]),
          opts.botId ? eq(attentionItem.botId, opts.botId) : undefined,
        ),
      )
      .orderBy(age(attentionItem.createdAt), age(attentionItem.id)),
  ]);
  const verdicts = new Map<string, Verdict>();
  const views: Awaited<ReturnType<WorkActions["views"]>> = new Map();
  // One batch after another: the pool is shared with everything else the server does.
  for (const batch of batches(rows)) {
    for (const [id, verdict] of await judge(db, actor.userId, batch, deviceApprovals))
      verdicts.set(id, verdict);
    const finished = batch.filter((r) => !verdicts.get(r.id)?.needed).map((r) => r.id);
    await closeAttentionIds(db, actor.userId, finished, "resolved");
    if (opts.details === "none" || !work) continue;
    const waiting = batch.filter((r) => verdicts.get(r.id)?.needed);
    for (const [id, view] of await work.views(waiting)) views.set(id, view);
  }

  const items: CatchUpItem<ProposalRow>[] = [
    ...proposals.map((p): CatchUpProposalItem<ProposalRow> => ({
      key: `proposal:${p.id}`,
      source: "proposal",
      id: p.id,
      botId: p.proposedByBotId ?? p.botId,
      createdAt: p.createdAt.toISOString(),
      expiresAt: p.expiresAt.toISOString(),
      resultLink: p.resultLink,
      urgency: "now",
      proposal: p,
    })),
    ...rows.flatMap((r): CatchUpCardItem[] => {
      const v = verdicts.get(r.id);
      if (!v?.needed) return [];
      const kind = r.kind as DecisionKind;
      return [
        {
          key: `card:${r.id}`,
          source: "card",
          id: r.id,
          kind,
          subjectId: r.subjectId,
          botId: r.botId,
          title: r.title,
          detail: r.detail,
          nextAction: r.nextAction,
          resultLink: r.resultLink,
          occurrences: r.occurrences,
          createdAt: r.createdAt.toISOString(),
          context: v.context,
          urgency: r.urgency,
          feedback: r.feedback,
          actions: ACTIONS[kind],
          ...(views.has(r.id) && { work: views.get(r.id)! }),
        },
      ];
    }),
  ];
  // The order is total (the key ends it), so a page cut from it is the same from one request to the next.
  const byAge = (a: CatchUpItem, b: CatchUpItem) =>
    time(a.createdAt) - time(b.createdAt) || a.key.localeCompare(b.key);
  if (opts.sort === "recent") return items.sort((a, b) => byAge(b, a));
  const deadline = (i: CatchUpItem) =>
    i.source === "proposal" ? time(i.expiresAt) : Number.POSITIVE_INFINITY;
  // What cannot wait goes first; within each urgency, what expires soonest, then the oldest.
  const rank = (i: CatchUpItem) => (i.urgency === "now" ? 0 : 1);
  return items.sort((a, b) => {
    const u = rank(a) - rank(b);
    if (u !== 0) return u;
    const d = deadline(a) - deadline(b);
    // Infinity - Infinity is NaN: two cards without a deadline fall through to age.
    if (d !== 0 && !Number.isNaN(d)) return d;
    return byAge(a, b);
  });
}

export function summarize(items: readonly CatchUpItem[]): CatchUpSummary {
  const byBot: Record<string, number> = {};
  for (const i of items) if (i.botId) byBot[i.botId] = (byBot[i.botId] ?? 0) + 1;
  return { count: items.length, byBot };
}

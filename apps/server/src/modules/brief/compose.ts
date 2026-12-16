/**
 * What goes in a brief, read from Zetta's own state (no model, nothing is changed): what waits on the person, ranked with `now` first;
 * what their bots are handling; what finished since the last brief; what failed or stalled since then. The text is written here, so a
 * brief costs no tokens and can never act.
 */
import type { Urgency } from "@zetta/core/attention-kinds";
import type { CatchUpItem } from "@zetta/core/catch-up";
import { mentionToken } from "@zetta/core/mentions";
import type { Database } from "@zetta/db";
import { and, desc, eq, gt, inArray, isNull, ne, or } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import {
  attentionItem,
  routine,
  routineRun,
  workflow,
  workflowRun,
} from "@zetta/db/schema/features";
import { task } from "@zetta/db/schema/tasks";
import { unsafeMemory } from "../features/knowledge";

/** Most lines one section shows; the rest is counted ("and 4 more"). */
export const SECTION_LINES = 8;
const TITLE_CHARS = 120;

export type BriefLine = {
  /** Stable id of what the line is about: two briefs with the same keys in a section say the same. */
  key: string;
  text: string;
  botId: string | null;
  urgency?: Urgency;
  link?: string | null;
  /** A state that lasts (a task that is blocked), not something that happened since the last brief: it is news only when it changes. */
  standing?: true;
};

export type BriefState = {
  waiting: BriefLine[];
  handling: BriefLine[];
  finished: BriefLine[];
  failed: BriefLine[];
};

/** What stands in place of a title that reads like an instruction to the Chief. */
const HIDDEN_TITLE = "(title hidden: it reads like an instruction)";
const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]/g;

/**
 * One line of text from something a bot or a person wrote. The brief is stored as a message the Chief reads back as its own, so a title is
 * data: no line breaks, fences, link or mention brackets, invisible characters, cut short; one that reads like an instruction is hidden.
 */
export const clean = (s: string) => {
  const line = s
    .replace(INVISIBLE, "")
    .replace(/```/g, "'''")
    .replace(/[[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TITLE_CHARS);
  return unsafeMemory(line) ? HIDDEN_TITLE : line;
};

/** What a queue entry is called in a brief. An approval has no title of its own: its kind and first change say what it is. */
function queueLine(i: CatchUpItem): BriefLine {
  if (i.source === "proposal") {
    const p = i.proposal as { kind?: string; diff?: { field?: string }[] };
    const what = p.diff?.[0]?.field ? `: ${p.diff[0].field}` : "";
    return {
      key: i.key,
      text: clean(`Approve a change${what}`),
      botId: i.botId,
      urgency: i.urgency,
      link: `/catch-up?item=${i.key}`,
    };
  }
  return {
    key: i.key,
    text: clean(i.title),
    botId: i.botId,
    urgency: i.urgency,
    link: `/catch-up?item=${i.key}`,
  };
}

/** Reads what a brief would say for this person since `since`. `queue` is the Catch up queue of the person (already ranked). */
export async function readBriefState(
  db: Pick<Database, "select">,
  userId: string,
  since: Date,
  queue: readonly CatchUpItem[],
): Promise<BriefState> {
  const cardTasks = new Set(
    queue.flatMap((i) => (i.source === "card" && i.subjectId ? [i.subjectId] : [])),
  );
  const [personTasks, botTasks, done, runs, flows, fyi] = await Promise.all([
    // Tasks a bot gave the person that have no card (the bot stopped raising everyday items, or a card was dismissed).
    db
      .select({ id: task.id, title: task.title, botId: task.botId })
      .from(task)
      .where(
        and(
          eq(task.assignee, "person"),
          eq(task.assigneeUserId, userId),
          ne(task.status, "done"),
          isNull(task.parentTaskId),
        ),
      )
      .orderBy(task.createdAt)
      .limit(50),
    db
      .select({
        id: task.id,
        title: task.title,
        botId: task.botId,
        status: task.status,
        followUp: task.followUp,
        reason: task.followUpReason,
        updatedAt: task.updatedAt,
      })
      .from(task)
      .where(
        and(
          eq(task.ownerUserId, userId),
          eq(task.assignee, "bot"),
          ne(task.status, "done"),
          isNull(task.parentTaskId),
        ),
      )
      .orderBy(desc(task.updatedAt))
      .limit(50),
    db
      .select({ id: task.id, title: task.title, botId: task.botId })
      .from(task)
      .where(
        and(
          eq(task.ownerUserId, userId),
          eq(task.status, "done"),
          isNull(task.parentTaskId),
          gt(task.updatedAt, since),
        ),
      )
      .orderBy(desc(task.updatedAt))
      .limit(SECTION_LINES * 2),
    db
      .select({
        id: routineRun.id,
        status: routineRun.status,
        title: routine.title,
        botId: routine.botId,
        routineId: routine.id,
      })
      .from(routineRun)
      .innerJoin(routine, eq(routine.id, routineRun.routineId))
      .where(
        and(
          eq(routineRun.ownerUserId, userId),
          inArray(routineRun.status, ["succeeded", "failed", "blocked"]),
          gt(routineRun.startedAt, since),
        ),
      )
      .orderBy(desc(routineRun.startedAt))
      .limit(100),
    db
      .select({ id: workflowRun.id, name: workflow.name, workflowId: workflow.id })
      .from(workflowRun)
      .innerJoin(workflow, eq(workflow.id, workflowRun.workflowId))
      .where(
        and(
          eq(workflowRun.ownerUserId, userId),
          eq(workflowRun.status, "failed"),
          gt(workflowRun.createdAt, since),
        ),
      )
      .orderBy(desc(workflowRun.createdAt))
      .limit(SECTION_LINES * 2),
    // Updates (not decisions) since the last brief that report an outcome.
    db
      .select({
        id: attentionItem.id,
        kind: attentionItem.kind,
        title: attentionItem.title,
        botId: attentionItem.botId,
      })
      .from(attentionItem)
      .where(
        and(
          eq(attentionItem.ownerUserId, userId),
          inArray(attentionItem.kind, ["background_done", "background_failed", "memory_stale"]),
          gt(attentionItem.createdAt, since),
          or(eq(attentionItem.status, "open"), eq(attentionItem.status, "acknowledged")),
        ),
      )
      .orderBy(desc(attentionItem.createdAt))
      .limit(SECTION_LINES * 2),
  ]);

  const waiting = [
    ...queue.map(queueLine),
    ...personTasks
      .filter((t) => !cardTasks.has(t.id))
      .map((t): BriefLine => ({
        key: `task:${t.id}`,
        text: clean(t.title),
        botId: t.botId,
        urgency: "today",
        link: `/tasks/${t.id}`,
      })),
  ];
  // The queue comes ranked; the tasks without a card are everyday items, after every `now` one.
  waiting.sort((a, b) => (a.urgency === "now" ? 0 : 1) - (b.urgency === "now" ? 0 : 1));

  const stalled = (t: (typeof botTasks)[number]) =>
    t.status === "blocked" || t.followUp === "paused";
  const handling = botTasks
    .filter((t) => !stalled(t))
    .map((t): BriefLine => ({
      key: `task:${t.id}:${t.status}`,
      text: clean(`${t.title} (${t.status.replace("_", " ")})`),
      botId: t.botId,
      link: `/tasks/${t.id}`,
    }));

  // Many runs of one routine are one line.
  const byRoutine = new Map<string, { title: string; botId: string; ok: number; bad: number }>();
  for (const r of runs) {
    const e = byRoutine.get(r.routineId) ?? { title: r.title, botId: r.botId, ok: 0, bad: 0 };
    if (r.status === "succeeded") e.ok++;
    else e.bad++;
    byRoutine.set(r.routineId, e);
  }
  const times = (n: number) => (n === 1 ? "once" : `${n} times`);
  const finished: BriefLine[] = [
    ...done.map((t) => ({
      key: `done:${t.id}`,
      text: clean(t.title),
      botId: t.botId,
      link: `/tasks/${t.id}`,
    })),
    ...[...byRoutine]
      .filter(([, e]) => e.ok > 0)
      .map(([id, e]) => ({
        key: `routine-ok:${id}:${e.ok}`,
        text: clean(`Routine "${e.title}" ran ${times(e.ok)}`),
        botId: e.botId,
        link: `/routines/${id}`,
      })),
    ...fyi
      .filter((c) => c.kind === "background_done")
      .map((c) => ({ key: `card:${c.id}`, text: clean(c.title), botId: c.botId })),
  ];
  const failed: BriefLine[] = [
    ...[...byRoutine]
      .filter(([, e]) => e.bad > 0)
      .map(([id, e]) => ({
        key: `routine-bad:${id}:${e.bad}`,
        text: clean(`Routine "${e.title}" failed ${times(e.bad)}`),
        botId: e.botId,
        link: `/routines/${id}`,
      })),
    ...flows.map((f) => ({
      key: `workflow:${f.id}`,
      text: clean(`Workflow "${f.name}" failed`),
      botId: null,
      link: "/routines",
    })),
    ...botTasks.filter(stalled).map((t) => ({
      key: `stalled:${t.id}:${t.status}:${t.followUp}`,
      standing: true as const,
      text: clean(
        t.status === "blocked"
          ? `${t.title} is blocked`
          : `${t.title} stopped${t.reason ? `: ${t.reason}` : ""}`,
      ),
      botId: t.botId,
      link: `/tasks/${t.id}`,
    })),
    ...fyi
      .filter((c) => c.kind !== "background_done")
      .map((c) => ({ key: `card:${c.id}`, text: clean(c.title), botId: c.botId })),
  ];
  return { waiting, handling, finished, failed };
}

/**
 * What says whether anything changed since the last brief: what waits, what bots handle and what stays stalled, by key. `finished` and the
 * failures hold only what happened since the last brief, so any line there is news by itself. An empty state has an empty digest.
 */
export function stateDigest(s: BriefState): string {
  const stalled = s.failed.filter((l) => l.standing);
  if (!s.waiting.length && !s.handling.length && !stalled.length) return "";
  const keys = [
    ...s.waiting.map((l) => `w:${l.key}:${l.urgency ?? ""}`),
    ...s.handling.map((l) => `h:${l.key}`),
    ...stalled.map((l) => `s:${l.key}`),
  ].sort();
  return new Bun.CryptoHasher("sha256").update(keys.join("\n")).digest("hex");
}

/**
 * Whether a brief is written for this time. Nothing that waits and nothing new: silent. Something new (finished, failed, or a change in
 * what waits or is handled): written. The first brief of the day also repeats what still waits, unchanged.
 */
export function shouldSpeak(s: BriefState, previousDigest: string, firstOfDay: boolean): boolean {
  const news = s.finished.length > 0 || s.failed.some((l) => !l.standing);
  const changed = stateDigest(s) !== previousDigest;
  if (news || changed)
    return news || s.waiting.length > 0 || s.handling.length > 0 || s.failed.length > 0;
  return firstOfDay && s.waiting.length > 0;
}

type Names = ReadonlyMap<string, string>;

function lineText(l: BriefLine, names: Names) {
  const who =
    l.botId && names.has(l.botId) ? ` · ${mentionToken("bot", l.botId, names.get(l.botId)!)}` : "";
  const text = l.link ? `[${l.text.replace(/[[\]]/g, "")}](${l.link})` : l.text;
  return `${l.urgency === "now" ? "**Now** · " : ""}${text}${who}`;
}

function section(title: string, lines: readonly BriefLine[], names: Names, numbered = false) {
  if (!lines.length) return [];
  const shown = lines.slice(0, SECTION_LINES);
  const more = lines.length - shown.length;
  return [
    `**${title}**`,
    ...shown.map((l, i) => `${numbered ? `${i + 1}.` : "-"} ${lineText(l, names)}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
    "",
  ];
}

/** The message, in Markdown, with bots named by mention so the chat shows who they are. */
export function briefText(s: BriefState, names: Names): string {
  const now = s.waiting.filter((l) => l.urgency === "now").length;
  const head =
    s.waiting.length === 0
      ? "Nothing waits on you."
      : now > 0
        ? `${s.waiting.length} ${s.waiting.length === 1 ? "thing waits" : "things wait"} on you, ${now} that cannot wait.`
        : `${s.waiting.length} ${s.waiting.length === 1 ? "thing waits" : "things wait"} on you.`;
  return [
    `**Your brief.** ${head}`,
    "",
    ...section("Waiting on you", s.waiting, names, true),
    ...section("Your bots are handling", s.handling, names),
    ...section("Finished since the last brief", s.finished, names),
    ...section("Failed or stalled", s.failed, names),
    "I only read where things stand; nothing was changed. Open Catch up to decide.",
  ]
    .join("\n")
    .trim();
}

/** The names of the bots a brief mentions, in one read. */
export async function botNames(db: Pick<Database, "select">, s: BriefState): Promise<Names> {
  const ids = [
    ...new Set(
      [...s.waiting, ...s.handling, ...s.finished, ...s.failed].flatMap((l) =>
        l.botId ? [l.botId] : [],
      ),
    ),
  ];
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: bot.id, name: bot.name })
    .from(bot)
    .where(inArray(bot.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

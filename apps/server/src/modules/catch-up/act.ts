import {
  ACTIONS,
  isDecisionKind,
  QUEUE_KINDS,
  type DecisionKind,
} from "@zetta/core/attention-kinds";
import type { OwnerDecision } from "@zetta/core/device-owner";
import { mentionToken } from "@zetta/core/mentions";
import type { Database } from "@zetta/db";
import { and, desc, eq, inArray } from "@zetta/db/query";
import { bot, goalLoop } from "@zetta/db/schema/chat";
import { attentionItem, routineTrigger } from "@zetta/db/schema/features";
import { inboundRoute } from "@zetta/db/schema/inbound";
import { memorySuggestion } from "@zetta/db/schema/memory";
import { task } from "@zetta/db/schema/tasks";
import { parseApprovalSubject } from "../devices/owner-channel";
import type { ChatService } from "../chat/service";
import type { LoopStore } from "../chat/loops";
import type { DiscussionStore } from "../discussions/store";
import type { EngineSetupService } from "../engines/setup";
import type { FirecrawlSetup } from "../firecrawl/setup";
import { closeAttentionIds } from "../features/attention";
import type { FeaturesService } from "../features/service";
import { AccessError, type ActiveActor } from "../identity/access";
import type { InboundService } from "../inbound/service";
import type { Memory } from "../memory/service";
import type { Budgets } from "../budget/service";
import type { Reviews } from "../reviews/service";
import type { TaskStore } from "../tasks/store";
import type { WorkActions } from "../work/actions";
import { isWorkCard } from "@zetta/core/work-suggestions";
import { judge } from "./queue";
import { setRaisingPaused } from "../brief/raising";

export type ActDeps = {
  db: Database;
  tasks: TaskStore;
  loops: LoopStore;
  discussions: DiscussionStore;
  memory: Memory;
  chat: Pick<
    ChatService,
    "sendMessage" | "setLoop" | "cancelTurn" | "answerPause" | "answerHeldSend"
  >;
  features: Pick<FeaturesService, "routines" | "routineTriggers" | "workflows">;
  inbound: Pick<InboundService, "setRoute">;
  /** A review's decision, from its card (modules/reviews). */
  reviews?: Pick<Reviews, "decide">;
  /** A bot's budget, from its card (modules/budget). */
  budgets?: Pick<Budgets, "raise">;
  engines?: Pick<EngineSetupService, "install">;
  services?: Pick<FirecrawlSetup, "install">;
  /** The buttons of the work cards (modules/work). */
  work?: Pick<WorkActions, "run" | "notNow">;
  /** Sends the person's answer to the computer where a request waits (modules/devices/owner-channel). False when it cannot be sent. */
  deviceApprovals?: {
    answer(userId: string, deviceId: string, approvalId: string, decision: OwnerDecision): boolean;
  };
};

/** The person asked for something this card does not offer (wrong action, missing or unexpected text). */
export class CatchUpError extends Error {
  constructor(
    readonly code: "NOT_AN_ACTION" | "INPUT_REQUIRED" | "NO_SUBJECT" | "UNSUPPORTED",
    message: string,
  ) {
    super(message);
  }
}

const TEXT_MAX = 4000;
/** How long a re-run is watched for an immediate refusal (agents paused, workflow gone) before it is left to finish on its own. */
const RUN_GRACE_MS = 2000;

/**
 * Acts on a decision card, or denies it. Every path checks that the card is the caller's and still open, runs the domain function the
 * card's kind names (see `ACTIONS`), and only then closes the card: a refusal from the domain leaves it in the queue.
 */
export function createCatchUpActions(deps: ActDeps) {
  const {
    db,
    tasks,
    loops,
    discussions,
    memory,
    chat,
    features,
    inbound,
    work,
    engines,
    services,
    deviceApprovals,
    reviews,
    budgets,
  } = deps;

  async function load(actor: ActiveActor, id: string) {
    const [row] = await db
      .select()
      .from(attentionItem)
      .where(
        and(
          eq(attentionItem.id, id),
          eq(attentionItem.ownerUserId, actor.userId),
          inArray(attentionItem.status, ["open", "acknowledged"]),
          inArray(attentionItem.kind, [...QUEUE_KINDS]),
        ),
      );
    if (!row || !isDecisionKind(row.kind)) throw new AccessError("NOT_FOUND");
    return { row, kind: row.kind };
  }

  /** Takes the card before its side effect runs. Only one caller gets the row, so a double click or a second tab cannot run it twice. */
  async function claim(actor: ActiveActor, row: typeof attentionItem.$inferSelect) {
    const taken = await db
      .update(attentionItem)
      .set({ status: "resolved", updatedAt: new Date() })
      .where(
        and(
          eq(attentionItem.id, row.id),
          eq(attentionItem.ownerUserId, actor.userId),
          inArray(attentionItem.status, ["open", "acknowledged"]),
        ),
      )
      .returning({ id: attentionItem.id });
    if (taken.length === 0) throw new AccessError("NOT_FOUND");
  }

  /** Puts a claimed card back as it was when its action failed, so the person can try again or drop it. */
  async function release(actor: ActiveActor, row: typeof attentionItem.$inferSelect) {
    await db
      .update(attentionItem)
      .set({ status: row.status, updatedAt: new Date() })
      .where(
        and(
          eq(attentionItem.id, row.id),
          eq(attentionItem.ownerUserId, actor.userId),
          eq(attentionItem.status, "resolved"),
        ),
      );
  }

  const subjectOf = (row: { subjectId: string | null }) => {
    if (!row.subjectId)
      throw new CatchUpError("NO_SUBJECT", "This card does not say what it is about. Dismiss it.");
    return row.subjectId;
  };

  /** The oldest-first list of open suggestions on a page: the one shown on the card is the newest. */
  async function newestSuggestion(actor: ActiveActor, pageId: string) {
    const [s] = await db
      .select({ id: memorySuggestion.id })
      .from(memorySuggestion)
      .where(
        and(
          eq(memorySuggestion.pageId, pageId),
          eq(memorySuggestion.pageOwnerUserId, actor.userId),
          eq(memorySuggestion.status, "open"),
        ),
      )
      .orderBy(desc(memorySuggestion.createdAt))
      .limit(1);
    if (!s) throw new AccessError("NOT_FOUND");
    return s;
  }

  /** A re-run can take as long as the workflow does: it is watched briefly for a refusal and then left to finish. */
  async function startRun(run: Promise<unknown>) {
    const early = await Promise.race([
      run.then(
        () => null,
        (e: unknown) => e,
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), RUN_GRACE_MS)),
    ]);
    if (early) throw early;
  }

  async function nudge(actor: ActiveActor, roomId: string, botId: string | null, text: string) {
    const [b] = botId ? await db.select({ name: bot.name }).from(bot).where(eq(bot.id, botId)) : [];
    await discussions.postAsOwner(
      actor,
      roomId,
      b && botId ? `${mentionToken("bot", botId, b.name)} ${text}` : text,
    );
  }

  async function ownedLoop(actor: ActiveActor, id: string) {
    const [l] = await db
      .select({ id: goalLoop.id })
      .from(goalLoop)
      .where(and(eq(goalLoop.id, id), eq(goalLoop.ownerUserId, actor.userId)));
    if (!l) throw new AccessError("NOT_FOUND");
  }

  async function runAction(
    actor: ActiveActor,
    row: typeof attentionItem.$inferSelect,
    kind: DecisionKind,
    text: string,
    seen: string | undefined,
  ) {
    switch (kind) {
      case "task_ask": {
        const taskId = subjectOf(row);
        if (text) {
          const [t] = await db
            .select({ conversationId: task.conversationId })
            .from(task)
            .where(eq(task.id, taskId));
          if (!t?.conversationId)
            throw new CatchUpError("UNSUPPORTED", "This task has no chat to answer in.");
          await chat.sendMessage(actor, t.conversationId, text);
        }
        await tasks.update(actor, taskId, { status: "done" });
        return;
      }
      case "task_follow":
        await tasks.update(actor, subjectOf(row), { followUp: "auto" });
        return;
      case "loop_paused": {
        const loopId = subjectOf(row);
        if (text) {
          await ownedLoop(actor, loopId);
          await loops.resumeWith(loopId, text);
        } else await chat.setLoop(actor, loopId, "running");
        return;
      }
      case "room_stuck":
      case "room_failed":
        await nudge(actor, subjectOf(row), row.botId, text);
        return;
      case "room_interrupted":
        await discussions.setStatus(actor, subjectOf(row), "resume");
        return;
      case "permission_request":
        await discussions.postAsOwner(actor, subjectOf(row), text);
        return;
      case "routine_failed":
      case "routine_interrupted":
        await features.routines.runNow(actor, subjectOf(row), `catch-up:${row.id}`, "background");
        return;
      case "routine_blocked":
        await features.routines.setPaused(actor, subjectOf(row), false);
        return;
      case "trigger_failing": {
        const triggerId = subjectOf(row);
        const [t] = await db
          .select({ routineId: routineTrigger.routineId })
          .from(routineTrigger)
          .where(
            and(eq(routineTrigger.id, triggerId), eq(routineTrigger.ownerUserId, actor.userId)),
          );
        if (!t) throw new AccessError("NOT_FOUND");
        await features.routineTriggers.setStatus(actor, t.routineId, triggerId, "active");
        return;
      }
      case "workflow_failed":
      case "workflow_interrupted":
        // The input of the failed run is not kept, so the run starts with none.
        await startRun(features.workflows.run(actor, subjectOf(row), "", `catch-up:${row.id}`));
        return;
      case "inbound_stopped": {
        const [r] = await db
          .select()
          .from(inboundRoute)
          .where(
            and(eq(inboundRoute.id, subjectOf(row)), eq(inboundRoute.ownerUserId, actor.userId)),
          );
        if (!r) throw new AccessError("NOT_FOUND");
        await inbound.setRoute(actor, r.botId, r.pluginId, {
          enabled: true,
          filter: r.filter,
          pollEverySeconds: r.pollEverySeconds,
        });
        return;
      }
      case "memory_suggestion": {
        // The token is the one the card carried: the text may have been replaced since the person read it, and then `decide` refuses.
        const s = await newestSuggestion(actor, subjectOf(row));
        await memory.decide(actor.userId, s.id, "accept", seen);
        return;
      }
      case "engine_install":
        if (!engines) throw new CatchUpError("UNSUPPORTED", "This card cannot be answered here.");
        await engines.install(actor, subjectOf(row));
        return;
      // Firecrawl is the only service the server installs.
      case "service_install":
        if (!services) throw new CatchUpError("UNSUPPORTED", "This card cannot be answered here.");
        await services.install(actor);
        return;
      // The answer goes to the person's own computer, which still decides: a request that was answered there, or refused by its own timeout,
      // is no longer waiting, and the card stays for the queue to close.
      case "device_approval": {
        const ref = parseApprovalSubject(row.subjectId);
        if (!ref || !deviceApprovals?.answer(actor.userId, ref.deviceId, ref.approvalId, "once"))
          throw new CatchUpError(
            "UNSUPPORTED",
            "That request is no longer waiting on your computer. Dismiss it.",
          );
        return;
      }
      // Keep going: the paused run carries on from where it stopped.
      case "run_paused":
        await chat.answerPause(actor, subjectOf(row), "continue");
        return;
      // Send anyway: the held call runs as the card showed it (see chat/send-check.ts).
      case "send_held":
        if (!(await chat.answerHeldSend(actor, row, "send")))
          throw new CatchUpError("UNSUPPORTED", "This can no longer be sent from here. Drop it.");
        return;
      // Turn back on: the bot raises everyday items for this person again (modules/brief/raising.ts).
      case "raising_paused":
        await setRaisingPaused(db, actor.userId, subjectOf(row), false);
        return;
      // Approve: the review closes as it is (modules/reviews).
      case "review":
        if (!reviews) throw new CatchUpError("UNSUPPORTED", "This card cannot be answered here.");
        await reviews.decide(actor, subjectOf(row), "approve");
        return;
      // Raise the limit by half: the bot runs again (modules/budget).
      case "budget_reached":
        if (!budgets) throw new CatchUpError("UNSUPPORTED", "This card cannot be answered here.");
        await budgets.raise(actor, subjectOf(row));
        return;
      // The person went to look: there is nothing to run, the card only needs to leave the queue.
      case "sign_in":
      case "inbound_unanswered":
      case "inbound_rate":
      case "bot_ask":
      case "update_available":
        return;
      // Work cards are answered through their options (see `act` below), never through this table.
      case "work_stuck":
      case "work_blocked":
      case "work_drift":
      case "work_checkin":
      case "work_nudge":
        return;
      case "connection_lost":
        throw new CatchUpError("NOT_AN_ACTION", "Reconnecting happens in the browser, not here.");
      case "proposal":
        throw new CatchUpError("NOT_AN_ACTION", "Approvals are decided from their own card.");
    }
  }

  async function runDeny(
    actor: ActiveActor,
    row: typeof attentionItem.$inferSelect,
    kind: DecisionKind,
  ) {
    switch (kind) {
      case "task_ask":
        // Only the owner can delete a task. An assignee who is not the owner just dismisses the card.
        await tasks.remove(actor, subjectOf(row)).catch((e: unknown) => {
          if (!(e instanceof AccessError)) throw e;
        });
        return;
      case "task_follow":
        await tasks.update(actor, subjectOf(row), { followUp: "off" });
        return;
      case "loop_paused":
        await chat.setLoop(actor, subjectOf(row), "cancelled");
        return;
      case "room_stuck":
      case "room_failed":
      case "room_interrupted": {
        // Same as the room's own Cancel: close it, then stop whatever its bots are still running.
        const room = await discussions.setStatus(actor, subjectOf(row), "cancel");
        await chat.cancelTurn(actor, room.conversationId);
        return;
      }
      case "permission_request":
        await discussions.postAsOwner(actor, subjectOf(row), "I deny this request.");
        return;
      // Refusing a request that is already gone has nothing to refuse: the card just leaves.
      case "device_approval": {
        const ref = parseApprovalSubject(row.subjectId);
        if (ref) deviceApprovals?.answer(actor.userId, ref.deviceId, ref.approvalId, "deny");
        return;
      }
      case "routine_failed":
        await features.routines.setPaused(actor, subjectOf(row), true);
        return;
      case "trigger_failing": {
        const triggerId = subjectOf(row);
        const [t] = await db
          .select({ routineId: routineTrigger.routineId })
          .from(routineTrigger)
          .where(
            and(eq(routineTrigger.id, triggerId), eq(routineTrigger.ownerUserId, actor.userId)),
          );
        if (!t) throw new AccessError("NOT_FOUND");
        await features.routineTriggers.setStatus(actor, t.routineId, triggerId, "paused");
        return;
      }
      case "memory_suggestion":
        await memory.decide(
          actor.userId,
          (await newestSuggestion(actor, subjectOf(row))).id,
          "reject",
        );
        return;
      // Stop here: the bot writes its answer from what it has, with no more steps.
      case "run_paused":
        await chat.answerPause(actor, subjectOf(row), "stop");
        return;
      // Drop it: nothing is sent. The bot may try again and is checked anew.
      case "send_held":
        await chat.answerHeldSend(actor, row, "drop");
        return;
      // Ask for changes: the notes go to whoever made it, and the next version is awaited (modules/reviews).
      case "review":
        if (!reviews) throw new CatchUpError("UNSUPPORTED", "This card cannot be answered here.");
        await reviews.decide(actor, subjectOf(row), "changes");
        return;
      // Nothing to undo: leaving it off, dismissing it or letting a paused routine stay paused is just closing the card.
      case "routine_blocked":
      case "raising_paused":
      case "budget_reached":
      case "routine_interrupted":
      case "workflow_failed":
      case "workflow_interrupted":
      case "inbound_stopped":
      case "inbound_unanswered":
      case "inbound_rate":
      case "sign_in":
      case "connection_lost":
      case "bot_ask":
      case "update_available":
      case "engine_install":
      case "service_install":
      case "proposal":
      // "Not now" on a work card: `deny` already asked the scan for quiet.
      case "work_stuck":
      case "work_blocked":
      case "work_drift":
      case "work_checkin":
      case "work_nudge":
        return;
    }
  }

  /** A memory page can hold several suggestions: after one is decided the card stays if more wait, so the queue decides, not this call. */
  async function settle(
    actor: ActiveActor,
    row: typeof attentionItem.$inferSelect,
    kind: DecisionKind,
    status: "resolved" | "cancelled",
  ) {
    if (kind === "memory_suggestion") {
      const verdict = (await judge(db, actor.userId, [row])).get(row.id);
      if (verdict?.needed) return;
      await closeAttentionIds(db, actor.userId, [row.id], "resolved");
      return;
    }
    await closeAttentionIds(db, actor.userId, [row.id], status);
  }

  return {
    async act(
      actor: ActiveActor,
      id: string,
      input: {
        text?: string | undefined;
        /** A work card: which of its options, and for "give it to someone else" who gets it. */
        option?: string | undefined;
        target?: string | undefined;
        /** A memory suggestion: the `seen` token its card carried. An accept without the token of the text now open is refused. */
        seen?: string | undefined;
      },
    ) {
      const { row, kind } = await load(actor, id);
      if (isWorkCard(kind)) {
        if (!work) throw new CatchUpError("UNSUPPORTED", "This card cannot be answered here.");
        const { done } = await work.run(actor, row, input);
        await settle(actor, row, kind, "resolved");
        return { ok: true as const, done };
      }
      const text = (input.text ?? "").trim().slice(0, TEXT_MAX);
      const mode = ACTIONS[kind].input;
      if (mode === "text" && !text)
        throw new CatchUpError("INPUT_REQUIRED", `${ACTIONS[kind].actLabel} needs a message.`);
      if (mode === "none" && text)
        throw new CatchUpError("UNSUPPORTED", `${ACTIONS[kind].actLabel} does not take a message.`);
      if (kind === "send_held") await claim(actor, row);
      try {
        await runAction(actor, row, kind, text, input.seen);
      } catch (e) {
        if (kind === "send_held") await release(actor, row);
        throw e;
      }
      await settle(actor, row, kind, "resolved");
      return { ok: true as const };
    },
    async deny(actor: ActiveActor, id: string) {
      const { row, kind } = await load(actor, id);
      if (isWorkCard(kind)) await work?.notNow(row);
      await runDeny(actor, row, kind);
      await settle(actor, row, kind, "cancelled");
      return { ok: true as const };
    },
  };
}

export type CatchUpActions = ReturnType<typeof createCatchUpActions>;

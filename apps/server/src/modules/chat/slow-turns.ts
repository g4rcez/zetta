import type { Database } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { bot, conversation } from "@zetta/db/schema/chat";
import { closeAttentionKey, raiseAttention } from "../features/attention";
import type { ActiveActor } from "../identity/access";
import { dockerConfig } from "./harness";
import { listProcesses, runsOf } from "./processes";
import type { ChatEvent } from "./service";
import { answersOf, slowDetail, type SlowAnswer } from "./turn-snapshot";
import type { createTurnRegistry } from "./turns";

type Slow = { userId: string; conversationId: string; workspaceId: string | undefined };

/**
 * The slow-turn watchdog: tells the person when a running turn has been silent for too long ("this bot is taking a long time"),
 * shows what it waits on, and closes the card when the turn ends, is stopped or the person chooses to keep waiting.
 * `turnLink` and `inWorkspaceOf` stay with the chat service (it also uses them to report a message that was not delivered).
 */
export function createSlowTurns(deps: {
  db: Database;
  turns: ReturnType<typeof createTurnRegistry<ChatEvent>>;
  slowTurnMs: number;
  loadConversation: (actor: ActiveActor, id: string) => Promise<unknown>;
  /** Where the person acts on a turn: a room's conversation is read-only, so its link opens the room; any other opens the chat. */
  turnLink: (conversationId: string) => Promise<string>;
  /** The registry holds the turns of every workspace: what is done about one is done in its own. */
  inWorkspaceOf: <T>(at: { workspaceId: string | undefined }, work: () => Promise<T>) => Promise<T>;
}) {
  const { db, turns, slowTurnMs, loadConversation, turnLink, inWorkspaceOf } = deps;
  const slowKey = (conversationId: string) => `slow-turn:${conversationId}`;
  /** The answers of a running turn with the CLI processes of each (the bot's CLI first, then what it runs). */
  const slowAnswers = async (rec: {
    events: readonly ChatEvent[];
    abort: AbortController;
  }): Promise<SlowAnswer[]> => {
    const answers = answersOf(rec.events);
    const runs = runsOf(rec.abort.signal);
    const bin = dockerConfig()?.bin;
    return Promise.all(
      answers.map(async (a) => ({
        ...a,
        processes: (
          await Promise.all(
            runs
              .filter((r) => r.botId === a.botId || (r.botId === undefined && answers.length === 1))
              .map((r) => listProcesses(r, bin)),
          )
        ).flat(),
      })),
    );
  };
  const flaggedSlow = new Map<string, Slow>(); // turn id -> chat, for turns already announced: one card per silence, not one per tick

  return {
    /** The source key of a chat's "taking long" card. */
    key: slowKey,
    /** Tells the user (a notification and a chat card) about turns silent for too long. Runs on the tick. */
    async flag() {
      // A turn that ended on its own (or was cancelled elsewhere) no longer needs its card.
      for (const [id, at] of flaggedSlow)
        if (!turns.running().some((r) => r.id === id)) {
          flaggedSlow.delete(id);
          await inWorkspaceOf(at, () =>
            closeAttentionKey(db, at.userId, slowKey(at.conversationId), "resolved"),
          ).catch(() => {});
        }
      for (const rec of turns.running()) {
        if (flaggedSlow.has(rec.id) || Date.now() - rec.lastEventAt < slowTurnMs) continue;
        // `user:conversation`, or `user:conversation:turn` for a room turn.
        const [userId, conversationId] = rec.key.split(":") as [string, string];
        flaggedSlow.set(rec.id, { userId, conversationId, workspaceId: rec.workspaceId });
        // A failure anywhere in here un-flags the turn: the next tick tries again, and the other slow turns are still checked.
        await inWorkspaceOf(rec, async () => {
          const [row] = await db
            .select({ botId: conversation.botId, name: bot.name })
            .from(conversation)
            .innerJoin(bot, eq(bot.id, conversation.botId))
            .where(and(eq(conversation.id, conversationId), eq(conversation.ownerUserId, userId)));
          const minutes = Math.round((Date.now() - rec.lastEventAt) / 60_000);
          const answers = await slowAnswers(rec).catch(() => []);
          const resultLink = await turnLink(conversationId).catch(() => `/chat/${conversationId}`);
          await raiseAttention(db, userId, {
            kind: "turn_slow",
            botId: answers[0]?.botId ?? row?.botId ?? null,
            title: `${answers[0]?.botName ?? row?.name ?? "A bot"} is taking a long time`,
            detail: slowDetail(minutes, answers),
            nextAction: resultLink.startsWith("/rooms")
              ? "Open the room: stop it, ask it to wrap up, or keep waiting."
              : "Open the chat: stop it, ask it to wrap up, or keep waiting.",
            resultLink,
            source: "bot",
            sourceKey: slowKey(conversationId),
          }).catch(() => flaggedSlow.delete(rec.id));
        }).catch(() => flaggedSlow.delete(rec.id));
      }
    },
    /** Is this chat's turn running, and since when has it been silent? The chat shows its "taking long" card from this. */
    async state(actor: ActiveActor, conversationId: string) {
      await loadConversation(actor, conversationId);
      const rec = turns.get(`${actor.userId}:${conversationId}`);
      const running = Boolean(rec && !rec.done);
      const idleMs = running ? Date.now() - rec!.lastEventAt : 0;
      return {
        running,
        idleMs,
        slowAfterMs: slowTurnMs,
        ...(running ? { startedAt: rec!.startedAt } : {}),
        // Listing processes costs a `ps`, so only a turn the card is about to show pays for it.
        answers: running && idleMs >= slowTurnMs ? await slowAnswers(rec!) : [],
      };
    },
    /** "Keep waiting": the silence timer starts again and the card closes; a new one comes after another full wait. */
    async keepWaiting(actor: ActiveActor, conversationId: string) {
      await loadConversation(actor, conversationId);
      const rec = turns.get(`${actor.userId}:${conversationId}`);
      if (rec && !rec.done) {
        rec.lastEventAt = Date.now();
        flaggedSlow.delete(rec.id);
      }
      await closeAttentionKey(db, actor.userId, slowKey(conversationId), "resolved");
      return { waiting: Boolean(rec && !rec.done) };
    },
    /** Closes a chat's "taking long" card (the turn was stopped). */
    closeCard: (userId: string, conversationId: string) =>
      closeAttentionKey(db, userId, slowKey(conversationId), "resolved"),
  };
}
export type SlowTurns = ReturnType<typeof createSlowTurns>;

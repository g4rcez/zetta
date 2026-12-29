import type { ActiveActor } from "../identity/access";
import type { LoopStore } from "./loops";
import type { ChatService } from "./service";
import { runTurnWhenFree } from "./turn-when-free";
import { TurnBusyError } from "./turns";

/** With the 5 seconds between tries, a busy chat is waited for about five minutes. */
const BUSY_RETRIES = 59;

/**
 * Continues one Claude Code run a restart cut off, in its own session. A conversation with an active goal loop is left to the loop driver.
 * A run that cannot be continued is logged: nothing else tells that it stopped.
 */
export async function resumeRun(
  deps: {
    loops: Pick<LoopStore, "active">;
    chat: Pick<ChatService, "startTurn">;
    actorFor: (userId: string) => Promise<ActiveActor | null>;
    retryMs?: number;
  },
  r: ReturnType<ChatService["takeResumable"]>[number],
): Promise<void> {
  try {
    if (await deps.loops.active(r.conversationId)) return;
    const actor = await deps.actorFor(r.ownerUserId);
    if (!actor) return;
    await runTurnWhenFree(
      () =>
        deps.chat.startTurn(actor, r.conversationId, {
          content: "Resuming after a server restart",
          clientRequestId: `resume:${r.messageId}`,
          resume: {
            sessionId: r.sessionId,
            prompt:
              "The server restarted while you were working on your previous reply. Continue the task from where you stopped; do not redo finished steps.",
          },
        }),
      BUSY_RETRIES,
      deps.retryMs,
    );
  } catch (e) {
    const why =
      e instanceof TurnBusyError
        ? "the chat stayed busy"
        : `name=${(e as Error | undefined)?.name ?? typeof e}`;
    console.error(`resume: failed conversation=${r.conversationId} ${why}`);
  }
}

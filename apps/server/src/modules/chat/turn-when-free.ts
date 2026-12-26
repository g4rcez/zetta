import type { ChatEvent } from "./service";
import { TurnBusyError } from "./turns";

type Saved = Extract<ChatEvent, { type: "message" }>["message"];

/** How long a turn that Zetta starts waits before it asks again whether the chat is free. */
const RETRY_MS = 5_000;

/**
 * Runs a turn that Zetta starts itself (a routine, a memory job, a goal loop, a task) and gives its saved reply. When the chat is busy,
 * because the person is talking there, it is started again every few seconds, `retries` times at most. `start` runs on each try, so what
 * must happen once (an upload) goes before it.
 */
export async function runTurnWhenFree(
  start: () => Promise<{ follow(): AsyncIterable<{ event: ChatEvent }> }>,
  retries: number,
  retryMs = RETRY_MS,
): Promise<Saved | undefined> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { follow } = await start();
      let saved: Saved | undefined;
      for await (const { event } of follow()) if (event.type === "message") saved = event.message;
      return saved;
    } catch (e) {
      if (!(e instanceof TurnBusyError) || attempt >= retries) throw e;
      await Bun.sleep(retryMs);
    }
  }
}

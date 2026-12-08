// What happens inside the app that a person can start a routine from ("when a bot delivers a file, run this"). A source calls `publishAppEvent`;
// whoever listens (the routine triggers) decides what to do. A listener that fails never breaks the source, and a source never waits for one.

/** The events a routine can listen for. Adding one means adding it here, to the picker in the web app, and to a source that publishes it. */
export const APP_EVENTS = [
  "artifact.published",
  "memory.written",
  "task.done",
  "message.bot_replied",
] as const;
export type AppEventName = (typeof APP_EVENTS)[number];

export type AppEvent = {
  name: AppEventName;
  workspaceId: string;
  /** Whose event it is: only this person's routines hear it. */
  ownerUserId: string;
  /** The thing it is about (the artifact), and what makes the event the same one when it is told twice. */
  subjectId: string;
  botId: string | null;
  /** Set when a routine run caused it, so a routine is never started by what it made itself. */
  routineId: string | null;
  /** The chat a bot did it in, when it did: a routine's own run is found from it, so it can be told apart when `routineId` is not known. */
  conversationId?: string | null;
  /** What a routine receives as its input: small, structured, no file contents. */
  data: Record<string, string | number | null>;
};
type Listener = (event: AppEvent) => PromiseLike<unknown> | unknown;

// Held on `globalThis`: a hot reload runs the registering code again, and a listener with the same key replaces the old one.
const holder = globalThis as { zettaAppEventListeners?: Map<string, Listener> };
const listeners = (holder.zettaAppEventListeners ??= new Map<string, Listener>());

export function onAppEvent(key: string, listener: Listener): void {
  listeners.set(key, listener);
}
export function publishAppEvent(event: AppEvent): void {
  for (const listener of listeners.values())
    try {
      void Promise.resolve(listener(event)).catch(() => {});
    } catch {
      /* a failing listener is its own business */
    }
}

// "A file was delivered": other parts of the server listen (the canvas puts it beside the chat that made it). A listener that fails or is slow never
// holds up or breaks the delivery.
import type { artifact } from "@zetta/db/schema/artifacts";

type Row = typeof artifact.$inferSelect;
type Listener = (row: Row) => PromiseLike<unknown> | unknown;

// Held on `globalThis`: a hot reload runs the registering code again, and a listener with the same key replaces the old one.
const holder = globalThis as { zettaArtifactListeners?: Map<string, Listener> };
const listeners = (holder.zettaArtifactListeners ??= new Map<string, Listener>());

/** Registers a listener under a key. A second call with the same key replaces the first. */
export function onArtifactPublished(key: string, listener: Listener): void {
  listeners.set(key, listener);
}
export function notifyArtifactPublished(row: Row): void {
  for (const listener of listeners.values())
    try {
      void Promise.resolve(listener(row)).catch(() => {});
    } catch {
      /* a failing listener is its own business */
    }
}

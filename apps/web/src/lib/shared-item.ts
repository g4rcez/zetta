/**
 * Something another app shared to Zetta (text, a link, files), held in memory between the page where the person picks where it goes
 * (`/share`) and the message box of the chat or room they picked. It is never stored: a reload drops it.
 */
export type HeldShare = { text: string; files: File[] };

let held: HeldShare | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export const isEmptyShare = (share: HeldShare | null) =>
  !share || (!share.text.trim() && share.files.length === 0);

export function holdShare(share: HeldShare | null): void {
  held = isEmptyShare(share) ? null : share;
  changed();
}

/** What is held, left in place (the `/share` page shows it). */
export const heldShare = (): HeldShare | null => held;

/** What is held, handed over once: the message box that mounts next takes it. */
export function takeHeldShare(): HeldShare | null {
  const share = held;
  if (share) {
    held = null;
    changed();
  }
  return share;
}

export function onHeldShare(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The draft with the shared text added under what was already written. */
export const withSharedText = (draft: string, text: string) =>
  !text.trim() ? draft : draft.trim() ? `${draft.replace(/\s+$/, "")}\n\n${text}` : text;

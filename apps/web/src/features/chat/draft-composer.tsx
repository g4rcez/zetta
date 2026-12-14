import { useEffect, useState, type ComponentProps, type RefObject } from "react";

import { takeHeldShare, withSharedText } from "@/lib/shared-item";

import { Composer } from "./composer";
import { useDraft } from "./use-draft";

export type DraftHandle = ReturnType<typeof useDraft>;

/**
 * The composer of the chat and of a room. It owns its draft text, so each keystroke renders this component and not the whole page.
 * `handle` gives the page adopt/clear. When the person came from "Share to Zetta" (`/share`), what they shared lands here: the text in
 * the draft and the files as attachments, ready to send.
 */
export function DraftComposer({
  storageKey,
  handle,
  ...props
}: Omit<ComponentProps<typeof Composer>, "value" | "onChange" | "incomingFiles"> & {
  storageKey: string | undefined;
  handle: RefObject<DraftHandle | null>;
}) {
  const draft = useDraft(storageKey);
  handle.current = draft;
  const [shared, setShared] = useState<File[]>();
  const { value, set } = draft;
  useEffect(() => {
    // A box that cannot be typed in (no bot yet, a read-only room) leaves the share for the one that can.
    if (props.disabled) return;
    const share = takeHeldShare();
    if (!share) return;
    if (share.text.trim()) set(withSharedText(value, share.text));
    if (share.files.length) setShared(share.files);
    // Runs when the box becomes usable; the draft's text is read once, at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.disabled, set]);
  return <Composer {...props} value={draft.value} onChange={draft.set} incomingFiles={shared} />;
}

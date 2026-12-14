import { useEffect, useState, useSyncExternalStore } from "react";

import { takeNativeShare } from "@/lib/native";
import { heldShare, holdShare, onHeldShare, type HeldShare } from "@/lib/shared-item";

export type IncomingShare = { state: "reading" | "ready"; share: HeldShare | null };

/**
 * What another app shared to Zetta, for the `/share` page. The phone app hands it over once; it is then held in memory until the
 * message box of the chosen chat or room takes it. In a browser there is never one.
 */
export function useIncomingShare(take: typeof takeNativeShare = takeNativeShare): IncomingShare {
  const share = useSyncExternalStore(onHeldShare, heldShare, () => null);
  const [state, setState] = useState<IncomingShare["state"]>(share ? "ready" : "reading");
  useEffect(() => {
    if (heldShare()) return setState("ready");
    let gone = false;
    void take()
      .catch(() => null)
      .then((found) => {
        // A share taken from the native side is kept even when this page has gone: the next visit shows it.
        if (found && !heldShare()) holdShare(found);
        if (!gone) setState("ready");
      });
    return () => {
      gone = true;
    };
  }, [take]);
  return { state, share };
}

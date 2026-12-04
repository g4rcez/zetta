import { useMemo } from "react";

import { usePreferences } from "../preferences/preferences";
import { useSidebarData } from "./sidebar-data";
import { pinnedBots, withPin } from "./sidebar-pins";

/**
 * Which bots are pinned to the top of the sidebar, and the way to pin or unpin one. Used by the Bots page and the sidebar's own rows, so
 * both say the same and write the same preference (`sidebarBots`).
 */
export function useSidebarPins() {
  const { bots } = useSidebarData();
  const { preferences, set } = usePreferences();
  const ids = useMemo(
    () => pinnedBots(bots, preferences.sidebarBots).map((b) => b.id),
    [bots, preferences.sidebarBots],
  );
  const pinned = useMemo(() => new Set(ids), [ids]);
  return {
    pinned,
    setPinned: (id: string, on: boolean) => set({ sidebarBots: withPin(ids, id, on) }),
  };
}

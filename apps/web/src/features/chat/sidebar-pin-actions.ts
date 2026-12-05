import { useMemo } from "react";

import { usePreferences } from "../preferences/preferences";
import { withPin } from "./sidebar-pins";

/**
 * Which bots are pinned to the top of the sidebar, and the way to pin or unpin one. Used by the Bots page and the sidebar's own rows, so
 * both say the same and write the same preference (`sidebarBots`).
 *
 * The saved list is written as it is: no screen holds every bot, so a pin that no loaded page shows must not be taken for a gone one.
 * A pin of a bot that is gone, or of the chief, is ignored where the pins are drawn (`pinnedBots`).
 */
export function useSidebarPins() {
  const { preferences, set } = usePreferences();
  const pinned = useMemo(() => new Set(preferences.sidebarBots), [preferences.sidebarBots]);
  return {
    pinned,
    setPinned: (id: string, on: boolean) =>
      set({ sidebarBots: withPin(preferences.sidebarBots, id, on) }),
  };
}

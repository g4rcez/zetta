import { useNavigate } from "@tanstack/react-router";
import { HashIcon } from "@phosphor-icons/react";
import { toast } from "@/lib/notify";

import { conversationRow, conversationRowIdle } from "@/components/sidebar-styles";
import { cn } from "@zetta/ui/lib/utils";

import { errorMessage } from "../chat/chat-client";
import { useTeams } from "../chat/sidebar-data";
import { teamsApi } from "./teams-api";

/** The teams the sidebar lists as a room to start: a chief and one more bot, no live room yet, and a name that matches the filter. */
export function teamRoomCandidates<T extends { id: string; name: string; members: unknown[] }>(
  teams: readonly T[],
  hasRoom: (teamId: string) => boolean,
  query: string,
) {
  return teams.filter(
    (t) => t.members.length > 1 && !hasRoom(t.id) && t.name.toLowerCase().includes(query),
  );
}

/**
 * Sidebar rows for the teams that can hold a room (a chief and one more bot) and have no live room yet. Opening one starts the
 * team's room, where the chief answers first. A team with a live room is listed as that room instead.
 */
export function TeamRoomRows({
  hasRoom,
  query,
}: {
  hasRoom: (teamId: string) => boolean;
  /** Lower-case filter text from the sidebar. */
  query: string;
}) {
  const navigate = useNavigate();
  const teams = useTeams();
  const open = async (id: string) => {
    try {
      await navigate({ to: "/rooms", search: { id: await teamsApi.chat(id) } });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return teamRoomCandidates(teams, hasRoom, query).map((t) => (
    <li key={t.id}>
      <button
        type="button"
        data-chat-row
        onClick={() => void open(t.id)}
        className={cn(conversationRow, conversationRowIdle)}
      >
        <span
          aria-hidden="true"
          className="grid size-9.5 shrink-0 place-items-center rounded-xl bg-sidebar-accent"
        >
          <HashIcon className="size-4 text-muted-foreground" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-5 font-medium">{t.name}</span>
          <span className="block truncate text-[0.8125rem] leading-5 text-muted-foreground">
            Team room, not started
          </span>
        </span>
      </button>
    </li>
  ));
}

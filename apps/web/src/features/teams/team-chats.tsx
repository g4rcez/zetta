import { useNavigate } from "@tanstack/react-router";
import { HashIcon } from "@phosphor-icons/react";
import { toast } from "@/lib/notify";

import { LoadMore } from "@/components/load-more";
import { conversationRow, conversationRowIdle } from "@/components/sidebar-styles";
import { cn } from "@zetta/ui/lib/utils";
import { useTranslation } from "@/i18n";

import { errorMessage } from "../chat/chat-client";
import { teamsApi } from "./teams-api";
import { useTeamPages } from "./use-teams";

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
  const { t } = useTranslation(["teams"]);
  const navigate = useNavigate();
  // The server narrows by the same text, so a search reaches teams past the first page.
  const list = useTeamPages({ q: query });
  const open = async (id: string) => {
    try {
      await navigate({ to: "/rooms", search: { id: await teamsApi.chat(id) } });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const rows = teamRoomCandidates(list.teams ?? [], hasRoom, query).map((team) => (
    <li key={team.id}>
      <button
        type="button"
        data-chat-row
        onClick={() => void open(team.id)}
        className={cn(conversationRow, conversationRowIdle)}
      >
        <span
          aria-hidden="true"
          className="grid size-9.5 shrink-0 place-items-center rounded-xl bg-sidebar-accent"
        >
          <HashIcon className="size-4 text-muted-foreground" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm leading-5 font-medium">{team.name}</span>
          <span className="block truncate text-[0.8125rem] leading-5 text-muted-foreground">
            {t("roomRow.notStarted")}
          </span>
        </span>
      </button>
    </li>
  ));
  return (
    <>
      {rows}
      {list.hasMore && <LoadMore as="li" hasMore loading={list.loadingMore} onMore={list.more} />}
    </>
  );
}

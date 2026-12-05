import { Link } from "@tanstack/react-router";
import { CrownIcon } from "@phosphor-icons/react";

import { LoadMore } from "@/components/load-more";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { useTeamPages } from "./use-teams";

/** The teams this bot belongs to, with a crown on the ones it leads. Set the lead on the Teams canvas. */
export function BotTeamsSection({ botId }: { botId: string }) {
  const { t } = useTranslation(["teams"]);
  const query = useTeamPages({ botId });
  if (query.error)
    return (
      <p role="alert" className="text-xs text-destructive">
        {errorMessage(query.error)}
      </p>
    );
  const teams = query.teams?.filter((team) => team.members.some((m) => m.botId === botId));
  if (!teams) return <p className="text-xs text-muted-foreground">{t("botSection.loading")}</p>;
  return (
    <section aria-label={t("title")} className="space-y-2 text-sm">
      {teams.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("botSection.none")}</p>
      ) : (
        <ul className="space-y-1.5">
          {teams.map((team) => {
            const me = team.members.find((m) => m.botId === botId)!;
            return (
              <li key={team.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{team.name}</span>
                {me.kind === "chief" ? (
                  <span className="flex items-center gap-1 text-xs text-warn">
                    <CrownIcon className="size-3" aria-hidden="true" />
                    {t("teamLead")}
                  </span>
                ) : (
                  <span className="truncate text-xs text-muted-foreground">
                    {me.role || t("member")}
                  </span>
                )}
              </li>
            );
          })}
          {query.hasMore && (
            <LoadMore as="li" hasMore loading={query.loadingMore} onMore={query.more} />
          )}
        </ul>
      )}
      <Link to="/teams" className="text-xs underline underline-offset-2">
        {t("botSection.openCanvas")}
      </Link>
    </section>
  );
}

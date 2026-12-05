import { Link } from "@tanstack/react-router";
import { useInfiniteQuery } from "@tanstack/react-query";

import { LoadMore } from "@/components/load-more";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import type { Bot } from "./chat-client";
import { routinesQueries } from "../routines/routines-api";
import { Empty, Loading } from "../shared/ui";

/** The server's routine states. One this list does not know is shown as the server names it. */
const STATUS_KEY = {
  paused: "routines.status.paused",
  scheduled: "routines.status.scheduled",
  running: "routines.status.running",
  failed: "routines.status.failed",
  interrupted: "routines.status.interrupted",
  blocked: "routines.status.blocked",
  completed: "routines.status.completed",
} as const;
const isKnownStatus = (status: string): status is keyof typeof STATUS_KEY =>
  Object.hasOwn(STATUS_KEY, status);

/** The routines this bot runs, each linking to its page; new ones are made on the Routines page or asked of the bot in words. */
export function BotRoutines({ bot }: { bot: Bot }) {
  const { t } = useTranslation(["chat"]);
  const q = useInfiniteQuery(routinesQueries.list({ botId: bot.id }));
  if (!q.data) return <Loading />;
  const mine = flatItems(q.data);
  const statusText = (status: string) => (isKnownStatus(status) ? t(STATUS_KEY[status]) : status);
  return (
    <div className="space-y-3 text-sm">
      {mine.length ? (
        <ul className="divide-y rounded-md border">
          {mine.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <Link to="/routines/$routineId" params={{ routineId: r.id }} className="underline">
                {r.title}
              </Link>
              <span className="text-xs text-muted-foreground">
                {statusText(r.paused ? "paused" : (r.status ?? "scheduled"))}
              </span>
            </li>
          ))}
          {q.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={q.isFetchingNextPage}
              onMore={() => void q.fetchNextPage()}
            />
          )}
        </ul>
      ) : (
        <Empty>{t("routines.none", { bot: bot.name })}</Empty>
      )}
      <Link to="/routines" className="text-xs underline">
        {t("routines.open")}
      </Link>
    </div>
  );
}

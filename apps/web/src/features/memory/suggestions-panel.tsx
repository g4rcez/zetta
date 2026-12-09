import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { BotIdentity } from "@/components/bot-identity";
import { LoadMore } from "@/components/load-more";
import { Button } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { call } from "../chat/chat-client";
import { useBotsById } from "../chat/use-bots";
import { Badge, list, listItem } from "../shared/ui";
import { RailSection } from "./rail-section";
import { useAction } from "./use-action";
import { memoryQueries } from "./memory-api";

const STATUS_KEY = {
  open: "memory:suggestionStatus.open",
  accepted: "memory:suggestionStatus.accepted",
  rejected: "memory:suggestionStatus.rejected",
  withdrawn: "memory:suggestionStatus.withdrawn",
  outdated: "memory:suggestionStatus.outdated",
} as const;

export function SuggestionsPanel() {
  const { t } = useTranslation(["memory"]);
  const incomingPages = useInfiniteQuery(memoryQueries.incoming());
  const outgoingPages = useInfiniteQuery(memoryQueries.outgoing());
  const incoming = flatItems(incomingPages.data);
  const outgoing = flatItems(outgoingPages.data);
  // The badge counts every one that waits: the server is asked only when they do not fit the first page.
  const counts = useQuery({
    ...memoryQueries.summary({}),
    enabled: Boolean(incomingPages.hasNextPage),
  });
  const bots = useBotsById(incoming.map((s) => s.botId)).bots;
  const { run, feedback } = useAction();
  if (!incoming.length && !outgoing.length) return null;
  return (
    <RailSection
      title={t("suggestions.title")}
      label={t("suggestions.label")}
      count={
        incomingPages.hasNextPage ? (counts.data?.suggestions ?? incoming.length) : incoming.length
      }
      description={t("suggestions.description")}
    >
      {incoming.length > 0 && (
        <ul className={list} aria-label={t("suggestions.incoming")}>
          {incoming.map((s) => (
            <li key={s.id} className={`${listItem} space-y-2`}>
              <p className="flex flex-wrap items-center gap-x-1.5">
                <Trans
                  t={t}
                  i18nKey="suggestions.suggestsChange"
                  values={{ name: s.botId ? "" : s.authorName, title: s.pageTitle }}
                  components={{
                    who: s.botId ? (
                      <BotIdentity
                        bot={
                          bots?.find((b) => b.id === s.botId) ?? {
                            id: s.botId,
                            name: s.botName ?? t("general.aBot"),
                          }
                        }
                        size={20}
                        className="w-auto flex-none"
                      />
                    ) : (
                      <span className="font-medium" />
                    ),
                    page: (
                      <Link
                        to="/memory/$slug"
                        params={{ slug: s.slug }}
                        className="font-medium hover:underline"
                      />
                    ),
                  }}
                />
                {s.baseVersion !== s.pageVersion && (
                  <span className="ml-2">
                    <Badge tone="warning">{t("suggestions.olderVersion")}</Badge>
                  </span>
                )}
              </p>
              {s.reason && (
                <p className="text-muted-foreground">
                  {t("suggestions.why", { reason: s.reason })}
                </p>
              )}
              <div className="grid gap-2 md:grid-cols-2">
                <div>
                  <p className="text-xs text-muted-foreground">{t("suggestions.now")}</p>
                  <p className="whitespace-pre-wrap break-words">{s.currentContent}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{t("suggestions.suggested")}</p>
                  <p className="whitespace-pre-wrap break-words">{s.content}</p>
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  size="xs"
                  onClick={() =>
                    void run(
                      () =>
                        // `seen` names the text on screen: the server refuses the accept if the author replaced it since.
                        call(`/api/memory-suggestions/${s.id}/decision`, "POST", {
                          decision: "accept",
                          seen: s.createdAt,
                        }),
                      t("suggestions.accepted"),
                    )
                  }
                >
                  {t("general.accept")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    void run(
                      () =>
                        call(`/api/memory-suggestions/${s.id}/decision`, "POST", {
                          decision: "reject",
                        }),
                      t("suggestions.rejected"),
                    )
                  }
                >
                  {t("general.reject")}
                </Button>
              </div>
            </li>
          ))}
          {incomingPages.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={incomingPages.isFetchingNextPage}
              onMore={() => void incomingPages.fetchNextPage()}
            />
          )}
        </ul>
      )}
      {outgoing.length > 0 && (
        <ul className={list} aria-label={t("suggestions.outgoing")}>
          {outgoing.map((s) => (
            <li
              key={s.id}
              className={`${listItem} flex flex-wrap items-center justify-between gap-2`}
            >
              <span>
                {t("suggestions.yours", { title: s.pageTitle })}{" "}
                <Badge
                  tone={
                    s.status === "accepted" ? "success" : s.status === "open" ? "info" : "neutral"
                  }
                >
                  {Object.hasOwn(STATUS_KEY, s.status)
                    ? t(STATUS_KEY[s.status as keyof typeof STATUS_KEY])
                    : s.status}
                </Badge>
              </span>
              {s.status === "open" && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    void run(
                      () => call(`/api/memory-suggestions/${s.id}`, "DELETE"),
                      t("suggestions.withdrawn"),
                    )
                  }
                >
                  {t("suggestions.withdraw")}
                </Button>
              )}
            </li>
          ))}
          {outgoingPages.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={outgoingPages.isFetchingNextPage}
              onMore={() => void outgoingPages.fetchNextPage()}
            />
          )}
        </ul>
      )}
      {feedback}
    </RailSection>
  );
}

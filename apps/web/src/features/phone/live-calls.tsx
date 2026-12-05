import { PhoneDisconnectIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";

import { LoadMore } from "@/components/load-more";
import { Button } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { formatPhone } from "./format";
import { phoneApi, phoneQueries, type LivePhoneCall } from "./phone-api";

/** One call that runs now, with the button that ends it. */
export function LiveCallCard({
  call,
  busy,
  error,
  onHangUp,
}: {
  call: Pick<LivePhoneCall, "botName" | "number" | "status">;
  busy: boolean;
  error?: string | undefined;
  onHangUp: () => void;
}) {
  const { t } = useTranslation(["phone"]);
  return (
    <div
      role="group"
      aria-label={t("live.label")}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm"
    >
      <span className="min-w-0 flex-1 break-words">
        <Trans
          t={t}
          i18nKey={call.status === "ringing" ? "live.calling" : "live.active"}
          values={{ name: call.botName }}
          components={{
            number: (
              <span className="font-medium">
                {call.number ? formatPhone(call.number) : t("live.aNumber")}
              </span>
            ),
          }}
        />
      </span>
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
      <Button size="sm" variant="destructive" disabled={busy} onClick={onHangUp}>
        <PhoneDisconnectIcon aria-hidden="true" /> {t("live.hangUp")}
      </Button>
    </div>
  );
}

/**
 * The calls bots placed for the chat that is open, while they run. It looks only where the installation has phone on, and only for a call
 * this chat asked for. The server ends the call; the outcome then arrives in the chat as a note.
 */
export function PhoneLiveCalls({ conversationId }: { conversationId: string | undefined }) {
  const { t } = useTranslation(["phone"]);
  const offer = useQuery(phoneQueries.offer());
  const live = useInfiniteQuery({
    ...phoneQueries.live(conversationId),
    enabled: Boolean(conversationId) && offer.data?.on === true,
    refetchInterval: (q) => (q.state.data?.pages[0]?.items.length ? 3_000 : 8_000),
  });
  const hang = useMutation({
    mutationFn: (id: string) => phoneApi.hangUp(id),
    onSettled: () => void live.refetch(),
  });
  const mine = flatItems(live.data);
  if (!mine.length) return null;
  return (
    <div className="space-y-2">
      {mine.map((c) => (
        <LiveCallCard
          key={c.id}
          call={c}
          busy={hang.isPending}
          error={hang.isError && hang.variables === c.id ? t("live.hangUpFailed") : undefined}
          onHangUp={() => hang.mutate(c.id)}
        />
      ))}
      <LoadMore
        hasMore={live.hasNextPage}
        loading={live.isFetchingNextPage}
        onMore={() => void live.fetchNextPage()}
      />
    </div>
  );
}

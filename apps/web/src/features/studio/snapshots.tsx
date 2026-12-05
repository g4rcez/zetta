import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { LoadMore } from "@/components/load-more";
import { intlLocale, useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { flatItems, pageInfiniteOptions } from "@/lib/page";
import { ApiError, call, errorMessage } from "../chat/chat-client";
import { Markdown } from "../chat/markdown";
import { ConfirmButton, Empty, list } from "../shared/ui";
import { useLoadError } from "./studio-queries";
import { Alert } from "@g4rcez/components/alert";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";

type Snap = { id: string; title: string; botName: string; createdAt: string; ownerUserId?: string };
type Part = {
  seq: number;
  role: string;
  author?: string;
  content: string;
  thread?: number;
  attachments?: string[];
  reactions?: Record<string, number>;
};
type Full = {
  title: string;
  botName: string;
  content: Part[];
  ownerUserId?: string;
  createdAt: string;
  revokedAt: string | null;
};

export function Snapshots({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const tf = useTimeFormat();
  const qc = useQueryClient();
  const listQuery = useInfiniteQuery(
    pageInfiniteOptions<Snap>(["snapshots", "list"], "/api/snapshots"),
  );
  useLoadError(listQuery.error, onError);
  const rows = listQuery.data && flatItems(listQuery.data);
  const [openId, setOpenId] = useState<string>();
  const { data: session } = authClient.useSession();
  const me = session?.user.id;
  const detail = useQuery({
    queryKey: ["snapshots", openId],
    queryFn: () => call<{ snapshot: Full }>(`/api/snapshots/${openId}`).then((r) => r.snapshot),
    enabled: !!openId,
  });
  const gone = detail.error instanceof ApiError && detail.error.status === 404;
  const failed = detail.isError && !gone;
  useEffect(() => {
    if (!failed) return;
    setOpenId(undefined);
    onError(errorMessage(detail.error, t("snapshots.openError")));
    // Only a new failure matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.error]);
  const open = openId ? { id: openId, snap: detail.data, gone } : undefined;
  async function revoke(id: string) {
    try {
      await call(`/api/snapshots/${id}`, "DELETE");
      // The one taken down, the list and its count.
      await qc.invalidateQueries({ queryKey: ["snapshots"] });
    } catch (e) {
      onError(errorMessage(e));
    }
  }
  const s = open?.snap;
  return (
    <section aria-label={t("snapshots.region")} className="space-y-3">
      {rows?.length === 0 && <Empty>{t("snapshots.empty")}</Empty>}
      <ul className={list}>
        {rows?.map((r) => (
          <li key={r.id}>
            <button
              className={`flex w-full min-w-0 items-baseline justify-between gap-3 px-4 py-3 text-left text-sm transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${open?.id === r.id ? "bg-accent" : ""}`}
              aria-current={open?.id === r.id}
              onClick={() => setOpenId(r.id)}
            >
              <span className="min-w-0 break-words">
                <span className="font-medium">{r.title}</span>
                <span className="text-muted-foreground"> · {r.botName}</span>
              </span>
              <time
                dateTime={r.createdAt}
                className="shrink-0 text-xs tabular-nums text-muted-foreground"
              >
                {new Date(r.createdAt).toLocaleDateString(intlLocale())}
              </time>
            </button>
          </li>
        ))}
        {listQuery.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={listQuery.isFetchingNextPage}
            onMore={() => void listQuery.fetchNextPage()}
          />
        )}
      </ul>
      {open?.gone && <Alert theme="warn">{t("snapshots.gone")}</Alert>}
      {open && !open.snap && !open.gone && (
        <p role="status" className="text-sm">
          {t("common:loading")}
        </p>
      )}
      {s && (
        <article
          aria-label={s.title}
          className="min-w-0 space-y-3 rounded-xl border bg-card p-5 text-sm"
        >
          <h3 className="text-base font-semibold tracking-tight">
            {s.title}{" "}
            <span className="font-normal text-muted-foreground">
              {t("snapshots.withBot", { bot: s.botName })}
            </span>
          </h3>
          <Alert theme="info">
            {t("snapshots.published", { date: formatDateTime(s.createdAt, tf) })}
          </Alert>
          {s.revokedAt && (
            <Alert theme="danger">
              {t("snapshots.takenDown", { date: formatDateTime(s.revokedAt, tf) })}
            </Alert>
          )}
          {!s.revokedAt && (
            <ol className="space-y-2">
              {s.content.map((p) => (
                <li
                  key={p.seq}
                  className={`min-w-0 rounded-lg p-3 ${p.role === "user" ? "bg-muted/60" : "border bg-background"}`}
                >
                  <p className="text-xs font-semibold">
                    #{p.seq}{" "}
                    {p.role === "user" ? t("snapshots.user") : (p.author ?? t("snapshots.bot"))}
                    {p.thread ? (
                      <span className="font-normal">
                        {" "}
                        {t("snapshots.replyTo", { number: p.thread })}
                      </span>
                    ) : null}
                  </p>
                  <div className="min-w-0 break-words">
                    <Markdown source={p.content} />
                  </div>
                  {p.attachments?.length ? (
                    <p className="text-xs text-muted-foreground">
                      {t("snapshots.attached", { files: p.attachments.join(", ") })}
                    </p>
                  ) : null}
                  {p.reactions && Object.keys(p.reactions).length ? (
                    <p className="text-xs">
                      {Object.entries(p.reactions)
                        .map(([e, n]) => `${e} ${n}`)
                        .join("  ")}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
          {!s.revokedAt && me && s.ownerUserId === me && (
            <div className="pt-1">
              <ConfirmButton
                label={t("snapshots.takeDown")}
                question={t("snapshots.takeDownQuestion")}
                confirmLabel={t("snapshots.takeDown")}
                onConfirm={() => revoke(open!.id)}
              />
            </div>
          )}
        </article>
      )}
    </section>
  );
}

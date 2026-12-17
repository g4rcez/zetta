import { HandshakeIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { LoadMore } from "@/components/load-more";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { relativeTime } from "../shared/relative-time";
import { Empty, list, listItem, Loading } from "../shared/ui";
import { createPortal, portalQueries, type PortalRow, type PortalStatus } from "./portals-api";

export const PORTAL_STATUS_KEY = {
  active: "portals:status.active",
  paused: "portals:status.paused",
  revoked: "portals:status.revoked",
} as const satisfies Record<PortalStatus, string>;

/** Where a portal stands, in words; the colour only helps. */
export function PortalStatusChip({ status }: { status: PortalStatus }) {
  const { t } = useTranslation(["portals"]);
  const tone =
    status === "active"
      ? "bg-success/10 text-success"
      : status === "paused"
        ? "bg-muted text-muted-foreground"
        : "bg-destructive/10 text-destructive";
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>
      {t(PORTAL_STATUS_KEY[status])}
    </span>
  );
}

/** Who each item waits on: the person, the client, or nobody (decided). */
export function Counters({
  needsYou,
  withClient,
  approved,
}: {
  needsYou: number;
  withClient: number;
  approved: number;
}) {
  const { t } = useTranslation(["portals"]);
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
      <div className="flex gap-1">
        <dt>{t("counters.needsYou")}</dt>
        <dd className={needsYou > 0 ? "font-semibold text-foreground" : ""}>{needsYou}</dd>
      </div>
      <div className="flex gap-1">
        <dt>{t("counters.withClient")}</dt>
        <dd>{withClient}</dd>
      </div>
      <div className="flex gap-1">
        <dt>{t("counters.approved")}</dt>
        <dd>{approved}</dd>
      </div>
    </dl>
  );
}

function PortalItemRow({ row }: { row: PortalRow }) {
  const { t } = useTranslation(["portals"]);
  return (
    <li>
      <Link
        to="/portals/$portalId"
        params={{ portalId: row.id }}
        className={`${listItem} flex flex-wrap items-center justify-between gap-x-6 gap-y-2 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`}
      >
        <span className="min-w-0 flex-1 basis-64 space-y-1">
          <span className="block truncate font-medium">{row.name}</span>
          <Counters needsYou={row.needsYou} withClient={row.withClient} approved={row.approved} />
        </span>
        <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
          <span>{t("counters.links", { count: row.links })}</span>
          <span>{relativeTime(row.updatedAt)}</span>
          <PortalStatusChip status={row.status} />
        </span>
      </Link>
    </li>
  );
}

/** What stands in the way of a client opening a link: portals off, or an address only this network can open. */
export function PortalsNotice() {
  const { t } = useTranslation(["portals"]);
  const { data } = useQuery(portalQueries.status());
  if (!data) return null;
  if (!data.enabled)
    return (
      <p role="status" className="rounded-lg border bg-muted/40 p-3 text-sm">
        {t("page.off")}
      </p>
    );
  if (data.reach === "public") return null;
  return (
    <p role="status" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
      {data.reach === "loopback"
        ? t("page.reachLoopback", { origin: data.origin })
        : t("page.reachPrivate", { origin: data.origin })}
    </p>
  );
}

/** Client portals: one page per client, opened from a link. The owner's board lists them with who each item waits on. */
export function PortalsPage() {
  const { t } = useTranslation(["portals"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const status = useQuery(portalQueries.status());
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery(
    portalQueries.list(),
  );
  const rows = flatItems(data);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const make = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const { portal } = await createPortal(name.trim());
      await qc.invalidateQueries({ queryKey: ["portals"] });
      await navigate({ to: "/portals/$portalId", params: { portalId: portal.id } });
    } catch {
      setProblem(t("create.error"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageFrame width="column">
      <PageHeader icon={HandshakeIcon} title={t("page.title")} lede={t("page.lede")} />
      <PortalsNotice />
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void make(e)}>
        <div className="min-w-0 flex-1 basis-64">
          <Input
            title={t("create.name")}
            name="name"
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={busy || !name.trim() || status.data?.enabled === false}>
          {busy ? t("create.making") : t("create.submit")}
        </Button>
      </form>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {t("page.loadError")}
        </p>
      ) : !data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty>{t("page.empty")}</Empty>
      ) : (
        <>
          <ul className={list}>
            {rows.map((row) => (
              <PortalItemRow key={row.id} row={row} />
            ))}
          </ul>
          <LoadMore
            hasMore={Boolean(hasNextPage)}
            loading={isFetchingNextPage}
            onMore={() => void fetchNextPage()}
            label={t("page.loadOlder")}
          />
        </>
      )}
    </PageFrame>
  );
}

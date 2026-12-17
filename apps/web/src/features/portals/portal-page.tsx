import { ArrowLeftIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { PageFrame } from "@/components/page-header";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorCode } from "../chat/chat-client";
import { Loading } from "../shared/ui";
import { AddReview, ItemRow } from "./portal-items";
import { LinkForm, LinkRow, ShownLink } from "./portal-links";
import { Counters, PortalStatusChip, PortalsNotice } from "./portals-page";
import {
  addItem,
  deletePortal,
  makeLink,
  portalQueries,
  removeItem,
  revokeLink,
  rotateLink,
  updatePortal,
  type MadeLink,
  type PortalStatus,
} from "./portals-api";

type Ask = "close" | "delete" | null;

/** One portal: what the client sees, the links that open it, and the controls to pause or close it. */
export function PortalPage({ portalId }: { portalId: string }) {
  const { t } = useTranslation(["portals"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data, error } = useQuery(portalQueries.one(portalId));
  const status = useQuery(portalQueries.status());
  const [name, setName] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [shown, setShown] = useState<{ made: MadeLink; label: string } | null>(null);
  const [ask, setAsk] = useState<Ask>(null);

  const act = async (work: () => Promise<unknown>, failed: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: ["portals"] });
      return true;
    } catch {
      setProblem(failed);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <PageFrame width="column">
        <p role="alert" className="text-sm text-destructive">
          {errorCode(error) === "NOT_FOUND" ? t("detail.notFound") : t("detail.loadError")}
        </p>
      </PageFrame>
    );
  }
  if (!data) {
    return (
      <PageFrame width="column">
        <Loading />
      </PageFrame>
    );
  }
  const { portal, items, links } = data;
  const closed = portal.status === "revoked";
  const reviewsShown = new Set(items.flatMap((i) => (i.reviewId ? [i.reviewId] : [])));
  const reviewItems = items.filter((i) => i.kind === "review");
  const counts = {
    needsYou: reviewItems.filter((i) => i.status === "changes_requested").length,
    withClient: reviewItems.filter((i) => i.status === "in_review" || i.status === "draft").length,
    approved: reviewItems.filter((i) => i.status === "approved").length,
  };
  const confirm = async () => {
    if (ask === "close") {
      await act(() => updatePortal(portalId, { status: "revoked" }), t("detail.error"));
      setAsk(null);
    } else if (await act(() => deletePortal(portalId), t("detail.error"))) {
      await navigate({ to: "/portals" });
    }
  };
  const setStatus = (next: PortalStatus) =>
    act(() => updatePortal(portalId, { status: next }), t("detail.error"));

  return (
    <PageFrame width="column">
      <Link
        to="/portals"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-4" />
        {t("detail.back")}
      </Link>
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 flex-1 basis-64 text-2xl text-balance">{portal.name}</h1>
        <PortalStatusChip status={portal.status} />
      </header>
      <Counters {...counts} />
      <PortalsNotice />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {closed ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("detail.closed")}
        </p>
      ) : (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (name?.trim())
              void act(() => updatePortal(portalId, { name: name.trim() }), t("detail.error")).then(
                (ok) => ok && setName(undefined),
              );
          }}
        >
          <div className="min-w-0 flex-1 basis-56">
            <Input
              title={t("detail.name")}
              name="name"
              maxLength={120}
              value={name ?? portal.name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            disabled={busy || !name?.trim() || name === portal.name}
          >
            {t("detail.save")}
          </Button>
        </form>
      )}

      <section aria-label={t("items.title")} className="space-y-3">
        <h2 className="text-base font-medium">{t("items.title")}</h2>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("items.none")}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {items.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                busy={busy || closed}
                onRemove={(i) => void act(() => removeItem(portalId, i.id), t("items.error"))}
              />
            ))}
          </ul>
        )}
        {!closed && (
          <AddReview
            shown={reviewsShown}
            busy={busy}
            onAdd={(id) => void act(() => addItem(portalId, id), t("items.error"))}
          />
        )}
      </section>

      <section aria-label={t("links.title")} className="space-y-3">
        <h2 className="text-base font-medium">{t("links.title")}</h2>
        {shown && (
          <ShownLink token={shown.made.token} label={shown.label} onDone={() => setShown(null)} />
        )}
        {links.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("links.none")}</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-lg border bg-card">
            {links.map((link) => (
              <LinkRow
                key={link.id}
                link={link}
                busy={busy || closed}
                onRotate={(l) =>
                  void act(async () => {
                    setShown({ made: await rotateLink(portalId, l.id), label: l.label });
                  }, t("links.error"))
                }
                onRevoke={(l) => void act(() => revokeLink(portalId, l.id), t("links.error"))}
              />
            ))}
          </ul>
        )}
        {!closed && (
          <LinkForm
            busy={busy}
            disabled={status.data?.enabled === false}
            onMake={(v) =>
              void act(async () => {
                setShown({ made: await makeLink(portalId, v), label: v.label });
              }, t("links.error"))
            }
          />
        )}
      </section>

      {!closed && (
        <div className="flex flex-wrap gap-2">
          {portal.status === "active" ? (
            <Button variant="outline" disabled={busy} onClick={() => void setStatus("paused")}>
              {t("detail.pause")}
            </Button>
          ) : (
            <Button variant="outline" disabled={busy} onClick={() => void setStatus("active")}>
              {t("detail.resume")}
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={() => setAsk("close")}>
            {t("detail.close")}
          </Button>
        </div>
      )}
      {ask ? (
        <div className="space-y-2 rounded-lg border p-3 text-sm">
          <p>{ask === "close" ? t("detail.closeAsk") : t("detail.deleteAsk")}</p>
          <div className="flex gap-2">
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => void confirm()}>
              {ask === "close" ? t("detail.closeYes") : t("detail.deleteYes")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setAsk(null)}>
              {t("detail.keep")}
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="ghost" size="sm" onClick={() => setAsk("delete")}>
          {t("detail.delete")}
        </Button>
      )}
    </PageFrame>
  );
}

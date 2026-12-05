import { useInfiniteQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Input } from "@/components/ui";
import { intlLocale, t, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { toast } from "@/lib/notify";

import { errorMessage } from "../chat/chat-client";
import { formText } from "../shared/form-data";
import { Badge, ConfirmButton, Loading, Panel } from "../shared/ui";
import { workspaceApi, workspaceQueries, type OperatedWorkspace } from "./workspace-api";

/** A limit as typed: empty is no limit. */
const limitOf = (text: string) => {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};
const used = (value: number, limit: number | null) =>
  limit === null
    ? value.toLocaleString(intlLocale())
    : t("workspace:operator.used", {
        value: value.toLocaleString(intlLocale()),
        limit: limit.toLocaleString(intlLocale()),
      });

/** Runs or minutes of a workspace's month, against its limit, with a warning once the limit is reached. */
function Meter({ label, value, limit }: { label: string; value: number; limit: number | null }) {
  const { t } = useTranslation(["workspace"]);
  const over = limit !== null && value >= limit;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <span className="text-muted-foreground">{label}: </span>
      {used(value, limit)}
      {over && <Badge tone="warning">{t("operator.limitReached")}</Badge>}
    </span>
  );
}

type RowProps = { workspace: OperatedWorkspace };
/** One workspace: its numbers, its limits and what root does with it. */
function OperatedRow({ workspace: w }: RowProps) {
  const { t } = useTranslation(["workspace", "common"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
      toast.success(done);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const saveLimits = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const runsPerMonth = limitOf(formText(data, "runs"));
    const minutes = limitOf(formText(data, "minutes"));
    if (runsPerMonth === undefined || minutes === undefined)
      return setError(t("operator.wholeNumber"));
    void act(
      () =>
        workspaceApi.setQuota(w.id, {
          runsPerMonth,
          runSecondsPerMonth: minutes === null ? null : minutes * 60,
        }),
      t("operator.limitsSaved", { name: w.name }),
    );
  };
  return (
    <li className="space-y-2 py-3" aria-label={w.name}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate font-medium">{w.name}</span>
          <span className="text-muted-foreground">{w.slug}</span>
          {w.own && <Badge>{t("operator.yours")}</Badge>}
          {w.status !== "active" && (
            <Badge tone="warning">
              {w.status === "suspended" ? t("operator.suspended") : t("operator.deleting")}
            </Badge>
          )}
        </span>
        <span className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(() => workspaceApi.download(w.id), t("operator.copyDownloaded"))
            }
          >
            {t("operator.download")}
          </Button>
          {!w.own && w.status !== "deleting" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void act(
                  () =>
                    workspaceApi.setStatus(w.id, w.status === "active" ? "suspended" : "active"),
                  w.status === "active"
                    ? t("operator.isSuspended", { name: w.name })
                    : t("operator.runsAgain", { name: w.name }),
                )
              }
            >
              {w.status === "active" ? t("operator.suspend") : t("operator.resume")}
            </Button>
          )}
          {!w.own && (
            <ConfirmButton
              label={t("common:delete")}
              size="xs"
              question={t("operator.deleteQuestion", { name: w.name })}
              confirmLabel={t("operator.deleteConfirm")}
              onConfirm={() =>
                act(() => workspaceApi.remove(w.id), t("operator.deleted", { name: w.name }))
              }
            />
          )}
        </span>
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span className="whitespace-nowrap">
          <span className="text-muted-foreground">{t("operator.people")}: </span>
          {w.people}
        </span>
        <Meter
          label={t("operator.runsThisMonth")}
          value={w.usage.runs}
          limit={w.quota.runsPerMonth}
        />
        <Meter
          label={t("operator.minutesThisMonth")}
          value={Math.ceil(w.usage.runSeconds / 60)}
          limit={
            w.quota.runSecondsPerMonth === null ? null : Math.round(w.quota.runSecondsPerMonth / 60)
          }
        />
      </p>
      <form onSubmit={saveLimits} className="flex flex-wrap items-end gap-2">
        <Input
          name="runs"
          title={t("operator.runsAMonth")}
          inputMode="numeric"
          placeholder={t("operator.noLimit")}
          defaultValue={w.quota.runsPerMonth ?? ""}
          className="w-32"
        />
        <Input
          name="minutes"
          title={t("operator.minutesAMonth")}
          inputMode="numeric"
          placeholder={t("operator.noLimit")}
          defaultValue={
            w.quota.runSecondsPerMonth === null ? "" : Math.round(w.quota.runSecondsPerMonth / 60)
          }
          className="w-32"
        />
        <Button type="submit" size="sm" variant="outline" disabled={busy}>
          {t("operator.saveLimits")}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-pretty text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * Root's view of every workspace on this server: names and numbers, never what is inside. Limits are what each may use a month; a run is
 * a bot answering or working once.
 */
export function OperatorPanel() {
  const { t } = useTranslation(["workspace"]);
  const workspaces = useInfiniteQuery(workspaceQueries.operator());
  const { isError, error, hasNextPage } = workspaces;
  const data = workspaces.data && flatItems(workspaces.data);
  return (
    <Panel
      title={t("operator.title")}
      // A count only when it is every workspace.
      count={hasNextPage ? undefined : data?.length}
      description={t("operator.description")}
    >
      {isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(error)}
        </p>
      ) : !data ? (
        <Loading />
      ) : (
        <ul className="divide-y" aria-label={t("operator.list")}>
          {data.map((w) => (
            <OperatedRow key={w.id} workspace={w} />
          ))}
          {hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={workspaces.isFetchingNextPage}
              onMore={() => void workspaces.fetchNextPage()}
            />
          )}
        </ul>
      )}
    </Panel>
  );
}

/** The owner's copy of the workspace they work in. */
export function DownloadWorkspace() {
  const { t } = useTranslation(["workspace"]);
  const [busy, setBusy] = useState(false);
  return (
    <Panel title={t("copy.title")} description={t("copy.description")}>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void workspaceApi
            .download()
            .then(() => void toast.success(t("operator.copyDownloaded")))
            .catch((e) => void toast.error(errorMessage(e)))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? t("copy.preparing") : t("operator.download")}
      </Button>
    </Panel>
  );
}

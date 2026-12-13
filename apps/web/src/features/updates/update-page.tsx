import { ArrowCircleUpIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  dayOf,
  UPDATE_COMMAND,
  VPS_UPDATE_COMMAND,
  type UpdateChange,
  type UpdatePreview,
} from "@zetta/core/update-check";
import { useRef } from "react";
import { toast } from "@/lib/notify";

import { Button } from "@/components/ui";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Trans, useTranslation } from "@/i18n";
import { ApiError, errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { ConfirmButton, Loading, Panel } from "../shared/ui";
import { beginFollow, currentFollow, useFollowUpdate } from "./update-follow";
import { UpdateProgressList } from "./update-progress";
import { LastResult } from "./update-result";
import {
  isUpdating,
  updatesApi,
  updatesQueries,
  UPDATING_POLL_MS,
  useIsAdmin,
  versionText,
  type VersionStatus,
} from "./updates-api";

const KIND_KEY = {
  feat: "updates:kind.feat",
  fix: "updates:kind.fix",
  perf: "updates:kind.perf",
} as const satisfies Record<UpdateChange["type"], string>;

/** The changes of the check grouped by day, newest day first (they arrive sorted that way). */
function byDay(changes: readonly UpdateChange[]): { day: string; items: UpdateChange[] }[] {
  const days: { day: string; items: UpdateChange[] }[] = [];
  for (const c of changes) {
    const last = days[days.length - 1];
    if (last?.day === c.day) last.items.push(c);
    else days.push({ day: c.day, items: [c] });
  }
  return days;
}

function ChangeList({ changes }: { changes: readonly UpdateChange[] }) {
  const { t } = useTranslation(["updates"]);
  return (
    <div className="space-y-4">
      {byDay(changes).map((d) => (
        <section key={d.day} aria-label={d.day} className="space-y-1.5">
          <h3 className="text-sm font-semibold tabular-nums">{d.day}</h3>
          <ul className="space-y-1">
            {d.items.map((c) => (
              <li key={`${c.sha}-${c.subject}`} className="text-sm text-pretty">
                <span className="font-medium">{t(KIND_KEY[c.type])}</span>
                {c.scope ? <span className="text-muted-foreground"> ({c.scope})</span> : null}
                {": "}
                {c.subject}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** A command, in a box, with a button that copies it. */
function UpdateCommand({
  command,
  title,
  description,
  note,
  label,
}: {
  command: string;
  title: string;
  description: string;
  /** The line under the box. */
  note?: React.ReactNode;
  /** The accessible name of the box, when a page shows more than one. */
  label?: string;
}) {
  const { t } = useTranslation(["updates", "common"]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      toast.success(t("command.copied"));
    } catch {
      toast.error(t("command.copyError"));
    }
  }
  return (
    <Panel title={title} description={description}>
      <div className="flex flex-wrap items-center gap-2">
        <code
          aria-label={label ?? t("command.label")}
          className="min-w-0 flex-1 basis-72 overflow-x-auto rounded-lg border bg-muted/40 px-3 py-2 font-mono text-sm whitespace-nowrap"
        >
          {command}
        </code>
        <Button type="button" variant="outline" onClick={() => void copy()}>
          {t("common:copy")}
        </Button>
      </div>
      {note ? <p className="text-xs text-pretty text-muted-foreground">{note}</p> : null}
    </Panel>
  );
}

/** The installer, for a server installed on this computer that does not run under the `zetta` program yet. */
function InstallerCommand() {
  const { t } = useTranslation(["updates"]);
  return (
    <UpdateCommand
      command={UPDATE_COMMAND}
      title={t("command.title")}
      description={t("launcher.absentBody")}
      note={
        <>
          <Trans
            t={t}
            i18nKey="launcher.startHint"
            components={{ start: <code className="font-mono" /> }}
          />{" "}
          <Trans
            t={t}
            i18nKey="command.note"
            components={{
              folder: <code className="font-mono" />,
              shell: <code className="font-mono" />,
            }}
          />
        </>
      }
    />
  );
}

/** What the check found, in a sentence. */
function Verdict({ status }: { status: VersionStatus }) {
  const { t } = useTranslation(["updates"]);
  // The launcher's preview compares with GitHub main exactly, so it is the answer; the changelog sentence would contradict it.
  const exact = Boolean(status.launcher?.preview);
  if (exact && (status.state === "behind" || status.state === "current")) return null;
  if (status.state === "behind")
    return (
      <p role="status" className="text-sm text-pretty">
        <Trans
          t={t}
          i18nKey="verdict.behind"
          values={{ date: status.latest?.date ?? "" }}
          components={{ when: <span className="tabular-nums" /> }}
        />
      </p>
    );
  if (status.state === "current")
    return (
      <p role="status" className="text-sm text-pretty">
        {t("verdict.current")}
      </p>
    );
  return (
    <p role="status" className="text-sm text-pretty text-muted-foreground">
      {status.check === "off"
        ? t("verdict.off")
        : !status.build
          ? t("verdict.noStamp")
          : t("verdict.unread")}
    </p>
  );
}

/** "Check for updates" and when the last check was. With the check off there is nothing to check. */
function CheckBar({ status }: { status: VersionStatus }) {
  const { t } = useTranslation(["updates"]);
  const qc = useQueryClient();
  const check = useMutation({
    mutationFn: updatesApi.check,
    onSuccess: (next) => qc.setQueryData(updatesQueries.version().queryKey, next),
    onError: (e) => toast.error(errorMessage(e, t("check.error"))),
  });
  if (status.check === "off") return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant="outline"
        disabled={check.isPending}
        onClick={() => check.mutate()}
      >
        {check.isPending ? t("check.checking") : t("check.button")}
      </Button>
      <p className="text-xs text-muted-foreground">
        {status.checkedAt
          ? t("check.checkedAt", { when: relativeTime(status.checkedAt) })
          : t("check.never")}
      </p>
    </div>
  );
}

// Not translated: commands typed in a terminal.
const DEPLOY_COMMAND = "zetta infra deploy";
const DEPLOY_REF_COMMAND = "zetta infra deploy --ref <git ref>";

/** A commit as the short id and, when the date is known, its day: `abc1234 (2026-11-10)`. */
function commitText(commit: string, date: string | null): string {
  const day = date ? (dayOf(date) ?? date) : null;
  return day ? `${commit.slice(0, 7)} (${day})` : commit.slice(0, 7);
}

/** What the updater found when it compared this server with GitHub main, in words: what Update now will do, or why it will not. */
function UpdatePreviewNote({ preview }: { preview: UpdatePreview }) {
  const { t } = useTranslation(["updates"]);
  const components = { commit: <code className="font-mono" /> };
  const remote = commitText(preview.remote.commit, preview.remote.date);
  const running = preview.running
    ? commitText(preview.running.commit, preview.running.date)
    : t("preview.unknownCommit");
  return (
    <p role="status" className="text-sm text-pretty">
      {preview.action === "install" && preview.running && (
        <Trans
          t={t}
          i18nKey="preview.install"
          values={{ to: remote, from: running }}
          components={components}
        />
      )}
      {preview.action === "install" && !preview.running && (
        <Trans
          t={t}
          i18nKey="preview.installOnly"
          values={{ to: remote }}
          components={components}
        />
      )}
      {preview.action === "none" && (
        <Trans t={t} i18nKey="preview.none" values={{ commit: remote }} components={components} />
      )}
      {preview.action === "refuse" && preview.running?.source === "clone" && (
        <Trans
          t={t}
          i18nKey="preview.refuseClone"
          values={{ running, remote }}
          components={components}
        />
      )}
      {preview.action === "refuse" && preview.running?.source !== "clone" && (
        <Trans
          t={t}
          i18nKey="preview.refuseOther"
          values={{ running, remote }}
          components={components}
        />
      )}
    </p>
  );
}

/** The commands that get past a refused update: from a clone, push and update or deploy again; otherwise deploy an older ref on purpose. */
function RefusedCommands({ preview }: { preview: UpdatePreview }) {
  const { t } = useTranslation(["updates"]);
  if (preview.running?.source === "clone")
    return (
      <>
        <UpdateCommand
          command={VPS_UPDATE_COMMAND}
          title={t("preview.afterPush")}
          description={t("preview.afterPushNote")}
          label={t("preview.afterPush")}
        />
        <UpdateCommand
          command={DEPLOY_COMMAND}
          title={t("preview.fromClone")}
          description={t("preview.fromCloneNote")}
          label={t("preview.fromClone")}
        />
      </>
    );
  return (
    <UpdateCommand
      command={DEPLOY_REF_COMMAND}
      title={t("preview.olderRef")}
      description={t("preview.olderRefNote")}
      label={t("preview.olderRef")}
    />
  );
}

/** The update that runs: what it says, the steps so far and how long it has run. */
function RunningPanel({ status }: { status: VersionStatus }) {
  const { t } = useTranslation(["updates"]);
  const progress = status.launcher?.progress ?? null;
  return (
    <Panel title={t("update.title")}>
      <p role="status" className="text-sm text-pretty">
        {t("update.running")}
      </p>
      {progress && <UpdateProgressList progress={progress} />}
    </Panel>
  );
}

/** Update now is offered when the updater's comparison says it installs something; without a comparison, when the changelog says behind. */
function canInstall(status: VersionStatus): boolean {
  const preview = status.launcher?.preview ?? null;
  return preview ? preview.action === "install" : status.state !== "current";
}

/** What the administrator can do about updating, by what the `zetta` program on the host says. */
function UpdatePanel({
  status,
  fresh,
  following,
}: {
  status: VersionStatus;
  fresh: boolean;
  following: boolean;
}) {
  const { t } = useTranslation(["updates"]);
  const qc = useQueryClient();
  const launcher = status.launcher;
  const update = useMutation({
    mutationFn: updatesApi.update,
    onSuccess: (next) => {
      // The page keeps following from here: the server goes away and comes back, and the result tells when it is done.
      beginFollow(status);
      qc.setQueryData(updatesQueries.version().queryKey, next);
      toast.success(t("update.started"));
    },
    onError: (e) => {
      toast.error(
        e instanceof ApiError && e.code === "LAUNCHER_BUSY"
          ? t("update.busy")
          : e instanceof ApiError && e.code === "LAUNCHER_ABSENT"
            ? t("update.absent")
            : errorMessage(e, t("update.error")),
      );
      void qc.invalidateQueries({ queryKey: updatesQueries.version().queryKey });
    },
  });
  if (following || update.isPending || launcher?.state === "updating")
    return <RunningPanel status={status} />;
  if (!launcher || launcher.state === "absent")
    return (
      <>
        <Alert theme="warn" role="status">
          {launcher?.kind === "vps"
            ? t("launcher.vpsTitle")
            : launcher?.kind === "compose"
              ? t("launcher.composeTitle")
              : t("launcher.absentTitle")}
        </Alert>
        {launcher?.lastResult && <LastResult result={launcher.lastResult} fresh={fresh} />}
        {launcher?.kind === "vps" ? (
          <UpdateCommand
            command={VPS_UPDATE_COMMAND}
            title={t("command.title")}
            description={t("launcher.vpsBody")}
            note={
              <Trans
                t={t}
                i18nKey="launcher.vpsStartHint"
                components={{
                  start: <code className="font-mono" />,
                  bootstrap: <code className="font-mono" />,
                  deploy: <code className="font-mono" />,
                }}
              />
            }
          />
        ) : (
          <InstallerCommand />
        )}
      </>
    );
  const preview = launcher.preview;
  return (
    <>
      <Panel title={t("update.title")} description={t("update.description")}>
        {preview ? (
          <UpdatePreviewNote preview={preview} />
        ) : (
          // Only the updater of a VPS compares with GitHub; for any other install a missing comparison is how it always is.
          launcher.kind === "vps" &&
          status.check !== "off" && (
            <p role="status" className="text-sm text-pretty text-muted-foreground">
              {t("preview.notCompared")}
            </p>
          )
        )}
        {canInstall(status) && (
          <div>
            <ConfirmButton
              label={t("update.now")}
              question={t("update.question")}
              confirmLabel={t("update.confirm")}
              onConfirm={() => update.mutate()}
            />
          </div>
        )}
        {launcher.lastResult && (
          <div className="border-t pt-4">
            <LastResult result={launcher.lastResult} fresh={fresh} />
          </div>
        )}
      </Panel>
      {preview?.action === "refuse" && <RefusedCommands preview={preview} />}
    </>
  );
}

/**
 * True when an update finished while this page was open: the page is then the old version and says so. It compares the result with the one
 * this page first saw, so it needs no clock (the browser and the computer that runs Zetta may be far apart), and a reload starts over.
 */
function useFreshResult(status: VersionStatus | undefined): boolean {
  const first = useRef<string | null | undefined>(undefined);
  const at = status?.launcher?.lastResult?.at ?? null;
  if (status && first.current === undefined) first.current = at;
  return at !== null && first.current !== undefined && at !== first.current;
}

/**
 * The Update page: what version this is, the changes published since, a button to check now, and the way to update it. With the `zetta`
 * program on the host (what install.sh sets up) the administrator updates with a button; without it the page says so and shows the one
 * command that does. For the administrator, who runs the server; a member is told so. The Catch up card and the sidebar mark both lead here.
 */
export function UpdatePage() {
  const { t } = useTranslation(["updates"]);
  const admin = useIsAdmin();
  const version = useQuery({
    ...updatesQueries.version(),
    enabled: admin,
    // While an update runs the server goes away and comes back: the page asks every few seconds until it says it is done.
    // After pressing Update now it also asks while the restarted server answers "absent", until its first report says how it ended.
    refetchInterval: (query) =>
      isUpdating(query.state.data) || currentFollow() !== null ? UPDATING_POLL_MS : false,
  });
  const fresh = useFreshResult(version.data);
  const follow = useFollowUpdate(version.data, version.isRefetchError);
  const restarting = follow.restarting || (version.isRefetchError && isUpdating(version.data));
  return (
    <PageFrame width="form">
      <PageHeader
        icon={ArrowCircleUpIcon}
        title={t("page.title")}
        lede={version.data ? versionText(version.data.build) : t("page.keepCurrent")}
      />
      {!admin ? (
        <p className="text-sm text-pretty text-muted-foreground">{t("page.adminOnly")}</p>
      ) : !version.data && version.isError ? (
        <Alert theme="danger">{errorMessage(version.error, t("page.versionError"))}</Alert>
      ) : !version.data ? (
        <Loading />
      ) : (
        <>
          <Verdict status={version.data} />
          {restarting && (
            <p role="status" className="text-sm text-pretty text-muted-foreground">
              {t("update.restarting")}
            </p>
          )}
          <CheckBar status={version.data} />
          {version.data.changes.length > 0 && (
            <Panel title={t("page.changed")} count={version.data.changes.length}>
              <ChangeList changes={version.data.changes} />
            </Panel>
          )}
          <UpdatePanel status={version.data} fresh={fresh} following={follow.following} />
        </>
      )}
    </PageFrame>
  );
}

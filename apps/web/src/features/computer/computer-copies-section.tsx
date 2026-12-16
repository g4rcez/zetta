import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Radiobox } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import { formatDateTime } from "@/features/preferences/time-format";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatBytes } from "@/features/server-monitor/format";
import { ConfirmButton } from "../shared/ui";
import { ApiError, call, errorMessage, type Bot } from "../chat/chat-client";

type PartState = "saved" | "absent" | "browser_open" | "off";
/** What a restore can put back: the bot's browser sign-ins, or the working folder its owner's code bots share. */
export type CopyPart = "profile" | "files";
export type ComputerCopy = {
  id: string;
  /** Kept with this bot, or with the shared folder. An older copy of a bot holds both parts. */
  series: "bot" | "shared";
  at: string;
  kind: "daily" | "before_restore";
  bytes: number;
  files: PartState;
  profile: PartState;
};
type SkipReason = "over_cap" | "restoring" | "browser_open" | "failed";
export type ComputerCopies = {
  items: ComputerCopy[];
  nextCursor: string | null;
  restoring: "yes" | "no";
  lastRestore: {
    at: string;
    profile?: { copyId: string; copyAt: string };
    files?: { copyId: string; copyAt: string };
    outcome: "restoring" | "done" | "failed";
    reason?: "safety_copy_skipped" | "unsafe_archive" | "failed";
  } | null;
  lastSkip: { at: string; reason: SkipReason } | null;
  lastSharedSkip: { at: string; reason: SkipReason } | null;
  filesAccess: "on" | "off";
  /** Only the folder's owner restores the shared files. */
  filesRestore: "yes" | "no";
  /** The other bots that use the same working folder. */
  sharedWith: string[];
  /** How many more do, in workspaces whose names this person may not read. */
  sharedElsewhere: number;
};
type Picked = Partial<Record<CopyPart, string>>;

const KIND_KEY = {
  daily: "computer:copies.kind.daily",
  before_restore: "computer:copies.kind.before_restore",
} as const satisfies Record<ComputerCopy["kind"], string>;
const FAILED_KEY = {
  safety_copy_skipped: "computer:copies.failed.safety_copy_skipped",
  unsafe_archive: "computer:copies.failed.unsafe_archive",
  failed: "computer:copies.failed.failed",
} as const;
const SKIPPED_KEY = {
  over_cap: "computer:copies.skipped.over_cap",
  restoring: "computer:copies.skipped.restoring",
  browser_open: "computer:copies.skipped.browser_open",
  failed: "computer:copies.skipped.failed",
} as const satisfies Record<SkipReason, string>;

const copiesKey = (botId: string) => ["computer", "copies", botId];
const holds = (c: ComputerCopy, part: CopyPart) => c[part] === "saved" || c[part] === "absent";

/** One part's copies, as a choice: leave it as it is, or one copy to put back. */
function CopyChoices({
  part,
  title,
  help,
  name,
  copies,
  selected,
  skip,
  onSelect,
}: {
  part: CopyPart;
  title: string;
  help: string;
  name: string;
  copies: ComputerCopy[];
  selected: string | undefined;
  skip: ComputerCopies["lastSkip"];
  onSelect: (id: string | undefined) => void;
}) {
  const { t } = useTranslation(["computer"]);
  const tf = useTimeFormat();
  return (
    <fieldset className="space-y-2 rounded-md border px-3 py-2">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      <p className="text-xs text-muted-foreground">{help}</p>
      {copies.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("copies.none")}</p>
      ) : (
        <ul className="space-y-1">
          <li>
            <Radiobox name={name} checked={!selected} onChange={() => onSelect(undefined)}>
              {t("copies.leave")}
            </Radiobox>
          </li>
          {copies.map((c) => (
            <li key={c.id}>
              <Radiobox name={name} checked={selected === c.id} onChange={() => onSelect(c.id)}>
                {[
                  formatDateTime(c.at, tf),
                  t(KIND_KEY[c.kind]),
                  formatBytes(c.bytes),
                  ...(c[part] === "absent" ? [t("copies.absent")] : []),
                  ...(part === "files" && c.series === "bot" ? [t("copies.older")] : []),
                ].join(" · ")}
              </Radiobox>
            </li>
          ))}
        </ul>
      )}
      {skip && <p className="text-xs text-muted-foreground">{t(SKIPPED_KEY[skip.reason])}</p>}
    </fieldset>
  );
}

/** Which other bots a restore of the shared files rolls back too. */
function SharedWarning({ names, elsewhere }: { names: string[]; elsewhere: number }) {
  const { t } = useTranslation(["computer"]);
  return (
    <div
      role="note"
      className="space-y-1 rounded-md border border-destructive/40 px-3 py-2 text-sm"
    >
      {names.length > 0 && (
        <p>{t("copies.affects", { bots: new Intl.ListFormat(intlLocale()).format(names) })}</p>
      )}
      {elsewhere > 0 && <p>{t("copies.affectsElsewhere", { count: elsewhere })}</p>}
      {names.length === 0 && elsewhere === 0 && <p>{t("copies.affectsNobody")}</p>}
    </div>
  );
}

/** What the last restore did, or why it did nothing. */
function RestoreOutcome({ last }: { last: NonNullable<ComputerCopies["lastRestore"]> }) {
  const { t } = useTranslation(["computer"]);
  const tf = useTimeFormat();
  if (last.outcome === "failed") return t(FAILED_KEY[last.reason ?? "failed"]);
  if (last.outcome !== "done") return null;
  const profile = last.profile && formatDateTime(last.profile.copyAt, tf);
  const files = last.files && formatDateTime(last.files.copyAt, tf);
  if (profile && files) return t("copies.done.both", { profile, files });
  if (files) return t("copies.done.files", { date: files });
  return profile ? t("copies.done.profile", { date: profile }) : null;
}

/** The saved copies of a bot's computer, with Restore. Shown to its owner and to administrators; for anyone else the server says no and nothing shows. */
export function ComputerCopiesSection({ bot }: { bot: Pick<Bot, "id" | "name"> }) {
  const { t } = useTranslation(["computer", "common"]);
  const tf = useTimeFormat();
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>();
  const [picked, setPicked] = useState<Picked>({});
  const copies = useQuery({
    queryKey: copiesKey(bot.id),
    queryFn: () => call<ComputerCopies>(`/api/bots/${bot.id}/computer-copies`),
    retry: false,
    // While a restore runs the list is read again until it ends.
    refetchInterval: (q) => (q.state.data?.restoring === "yes" ? 2000 : false),
  });
  // The server says no (403, 404) to anyone who may not see the copies: nothing shows. Any other failure is shown, never hidden.
  const denied =
    copies.error instanceof ApiError &&
    (copies.error.status === 403 || copies.error.status === 404);
  if (denied) return null;
  if (copies.isError && !copies.data)
    return <Alert theme="danger">{errorMessage(copies.error)}</Alert>;
  const data = copies.data;
  if (!data) return <p className="text-xs text-muted-foreground">{t("copies.loading")}</p>;

  const signIns = data.items.filter((c) => holds(c, "profile"));
  const files = data.items.filter((c) => holds(c, "files"));
  // A pick counts only while its copy is still listed.
  const profileCopy = signIns.find((c) => c.id === picked.profile);
  const filesCopy =
    data.filesAccess === "on" && data.filesRestore === "yes"
      ? files.find((c) => c.id === picked.files)
      : undefined;
  const question =
    profileCopy && filesCopy
      ? t("copies.restoreQuestion.both", {
          name: bot.name,
          profile: formatDateTime(profileCopy.at, tf),
          files: formatDateTime(filesCopy.at, tf),
        })
      : filesCopy
        ? t("copies.restoreQuestion.files", { date: formatDateTime(filesCopy.at, tf) })
        : profileCopy
          ? t("copies.restoreQuestion.profile", {
              name: bot.name,
              date: formatDateTime(profileCopy.at, tf),
            })
          : undefined;

  async function restore() {
    setStatus(undefined);
    try {
      await call(`/api/bots/${bot.id}/computer-copies/restore`, "POST", {
        ...(profileCopy ? { profile: profileCopy.id } : {}),
        ...(filesCopy ? { files: filesCopy.id } : {}),
      });
      setPicked({});
      setStatus(t("copies.started"));
    } catch (e) {
      setStatus(errorMessage(e));
    }
    await qc.invalidateQueries({ queryKey: copiesKey(bot.id) });
  }

  return (
    <section aria-label={t("copies.title")} className="space-y-2">
      {copies.isError ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("copies.refreshFailed")}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("copies.help")}</p>
      {data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("copies.empty")}</p>
      ) : (
        <>
          <CopyChoices
            part="profile"
            title={t("copies.signIns.title", { name: bot.name })}
            help={t("copies.signIns.help")}
            name={`copies-profile-${bot.id}`}
            copies={signIns}
            selected={profileCopy?.id}
            skip={data.lastSkip}
            onSelect={(id) => setPicked((p) => ({ ...p, profile: id }))}
          />
          {data.filesAccess === "on" && data.filesRestore === "no" && (
            <p className="text-sm text-muted-foreground">{t("copies.filesOwnerOnly")}</p>
          )}
          {data.filesAccess === "on" && data.filesRestore === "yes" && (
            <CopyChoices
              part="files"
              title={t("copies.shared.title")}
              help={t("copies.shared.help")}
              name={`copies-files-${bot.id}`}
              copies={files}
              selected={filesCopy?.id}
              skip={data.lastSharedSkip}
              onSelect={(id) => setPicked((p) => ({ ...p, files: id }))}
            />
          )}
          {filesCopy && <SharedWarning names={data.sharedWith} elsewhere={data.sharedElsewhere} />}
          {data.restoring === "no" && question && (
            <ConfirmButton
              // A changed choice asks again.
              key={`${profileCopy?.id}:${filesCopy?.id}`}
              label={t("copies.restore")}
              question={question}
              confirmLabel={t("copies.restore")}
              onConfirm={restore}
            />
          )}
        </>
      )}
      <p role="status" className="text-xs empty:hidden">
        {data.restoring === "yes" ? (
          t("copies.restoring")
        ) : status ? (
          status
        ) : data.lastRestore ? (
          <RestoreOutcome last={data.lastRestore} />
        ) : null}
      </p>
    </section>
  );
}

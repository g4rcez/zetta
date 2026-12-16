import { Alert } from "@g4rcez/components/alert";
import { FileUpload } from "@g4rcez/components/file-upload";
import { ChatsIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { SearchBotSelect } from "@/components/bot-picker-pages";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui";
import { intlLocale, t as translate, useTranslation } from "@/i18n";
import { ApiError } from "../chat/chat-client";
import { HistoryFileError, importHistory, totals, type HistoryImportResult } from "./history-file";

/** What the file field takes, as `react-dropzone` wants it: a type, then the extensions that count as it. */
const FILE_ACCEPT = { "application/zip": [".zip"], "application/json": [".json"] };

/** The server's reasons for refusing a file (apps/server/src/modules/history-import/parse.ts), as this page says them. */
const SERVER_ERROR_KEY = {
  EMPTY_FILE: "historyImport:error.emptyFile",
  TOO_LARGE: "historyImport:error.tooLarge",
  UNREADABLE_ARCHIVE: "historyImport:error.unreadable",
  NO_CONVERSATIONS_FILE: "historyImport:error.noConversationsFile",
  NOT_JSON: "historyImport:error.notJson",
  UNKNOWN_FORMAT: "historyImport:error.unknownFormat",
  NOT_FOUND: "historyImport:error.botUnavailable",
} as const;
const FILE_ERROR_KEY = {
  unreadable: "historyImport:error.unreadable",
  noConversationsFile: "historyImport:error.noConversationsFile",
  notJson: "historyImport:error.notJson",
  unknownFormat: "historyImport:error.unknownFormat",
  tooLarge: "historyImport:error.tooLarge",
} as const satisfies Record<HistoryFileError["code"], string>;

function errorText(e: unknown) {
  if (e instanceof HistoryFileError) return translate(FILE_ERROR_KEY[e.code]);
  if (e instanceof ApiError && e.code in SERVER_ERROR_KEY)
    return translate(SERVER_ERROR_KEY[e.code as keyof typeof SERVER_ERROR_KEY]);
  return e instanceof Error && e.message ? e.message : translate("chat:error.generic");
}

const RESULT_ROWS = [
  ["imported", "historyImport:result.imported"],
  ["alreadyThere", "historyImport:result.alreadyThere"],
  ["skipped", "historyImport:result.skipped"],
  ["messages", "historyImport:result.messages"],
  ["messagesSkipped", "historyImport:result.messagesSkipped"],
] as const;

/** What an import did, in numbers, with the way to the chats it made. */
export function ImportResult({ result, botId }: { result: HistoryImportResult; botId: string }) {
  const { t } = useTranslation(["historyImport"]);
  const count = totals(result);
  return (
    <section aria-labelledby="history-import-result" className="space-y-3 border-t pt-6">
      <h2 id="history-import-result" className="text-base font-medium">
        {t("result.title")}
      </h2>
      <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 text-sm">
        {RESULT_ROWS.map(([key, label]) => (
          <div key={key} className="contents" data-count={key}>
            <dt className="text-muted-foreground">{t(label)}</dt>
            <dd className="text-right font-medium tabular-nums">
              {count[key].toLocaleString(intlLocale())}
            </dd>
          </div>
        ))}
      </dl>
      {count.skipped + count.messagesSkipped > 0 && (
        <p className="text-xs text-muted-foreground">{t("result.skippedHelp")}</p>
      )}
      {count.imported + count.alreadyThere > 0 && (
        <Link
          to="/chat/{-$chatId}"
          search={{ bot: botId }}
          className="inline-flex text-sm font-medium text-primary hover:underline"
        >
          {t("result.openChats")}
        </Link>
      )}
    </section>
  );
}

type Progress = { part: number; of: number };

/** Bring the chats of another assistant into chats with one of the person's bots: pick the bot, upload the export file, read the numbers. */
export function HistoryImportPage() {
  const { t } = useTranslation(["historyImport"]);
  const [botId, setBotId] = useState("");
  // The dropzone does not put its file in the form: the chosen file is read from here.
  const [chosen, setChosen] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ result: HistoryImportResult; botId: string }>();

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(undefined);
    if (!botId) return setError(t("form.chooseBot"));
    if (!chosen?.size) return setError(t("form.chooseFile"));
    setBusy(true);
    setDone(undefined);
    setProgress(undefined);
    try {
      const result = await importHistory(botId, chosen, (part, of) => setProgress({ part, of }));
      setDone({ result, botId });
      setChosen(undefined);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageFrame width="form">
      <nav aria-label={t("page.breadcrumb")} className="text-sm text-muted-foreground">
        <Link to="/preferences" className="hover:underline">
          {t("page.preferences")}
        </Link>{" "}
        / {t("page.title")}
      </nav>
      <PageHeader icon={ChatsIcon} title={t("page.title")} lede={t("page.intro")} />
      <form onSubmit={(e) => void submit(e)} className="space-y-4" aria-label={t("form.label")}>
        <SearchBotSelect
          label={t("form.bot")}
          name="botId"
          value={botId}
          onChange={setBotId}
          placeholder={t("form.botPlaceholder")}
          required
        />
        <div className="space-y-1.5">
          <span className="text-sm font-medium">{t("form.file")}</span>
          <FileUpload
            name="file"
            accept={FILE_ACCEPT}
            files={chosen ? [chosen] : []}
            onDrop={(files) => setChosen(files[0])}
            onDeleteFile={() => setChosen(undefined)}
            idle={<p className="text-sm text-muted-foreground">{t("form.fileIdle")}</p>}
          />
          <p className="text-xs text-muted-foreground">{t("form.fileHelp")}</p>
          <p className="text-xs text-muted-foreground">{t("form.again")}</p>
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? t("form.importing") : t("form.submit")}
        </Button>
        <p role="status" className="text-xs text-muted-foreground empty:hidden">
          {busy && progress && progress.of > 1
            ? t("form.importingPart", { part: progress.part, of: progress.of })
            : null}
        </p>
        {error && <Alert theme="danger">{error}</Alert>}
      </form>
      {done && <ImportResult result={done.result} botId={done.botId} />}
    </PageFrame>
  );
}

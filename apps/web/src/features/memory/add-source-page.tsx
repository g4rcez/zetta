import { FileUpload } from "@g4rcez/components/file-upload";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { EditorField } from "@/components/editor/editor";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { Button, Input } from "@/components/ui";
import { intlLocale, t as translate, useTranslation } from "@/i18n";
import { call } from "../chat/chat-client";
import { useChief, type BotFilters } from "../chat/use-bots";
import { Badge, list, listItem } from "../shared/ui";
import { Segmented } from "../tasks/task-filter-bar";
import { useAction } from "./use-action";
import {
  memoryQueries,
  SOURCE_KEY,
  type Checks,
  type IngestStarted,
  type Screen,
} from "./memory-api";

/** The chief reads a source by default; the picker offers the other bots. */
const SPECIALISTS: BotFilters = { kind: "specialist" };

/** What the file field takes, as `react-dropzone` wants it: a type, then the extensions that count as it. */
const FILE_ACCEPT = { "text/*": [".txt", ".md", ".markdown", ".csv", ".json", ".log"] };
export const SOURCE_FROM = ["url", "text", "file"] as const;
export type SourceFrom = (typeof SOURCE_FROM)[number];
/** What the address holds: which way the source comes in. `url` is the default and stays out of the address. */
export type AddSourceSearch = { from?: "text" | "file" };
export const parseAddSourceSearch = (raw: Record<string, unknown>): AddSourceSearch =>
  raw.from === "text" || raw.from === "file" ? { from: raw.from } : {};

/** The most characters a source holds (the server's limit, MEMORY_LIMITS.source). */
const MAX_CHARS = 100_000;
const TAB_KEY = {
  url: SOURCE_KEY.url,
  text: "memory:addSource.pastedText",
  file: "memory:addSource.file",
} as const satisfies Record<SourceFrom, string>;
/** The sentence under a flagged passage: who found it, and whether it could be taken out. */
const FOUND_KEY = {
  model: {
    removed: "memory:addSource.foundByChief",
    kept: "memory:addSource.foundByChiefNotRemoved",
  },
  pattern: {
    removed: "memory:addSource.foundByPattern",
    kept: "memory:addSource.foundByPatternNotRemoved",
  },
} as const;

/** What the screen found, in words, with each passage that was cut out of the copy a bot reads. */
function ScreenReport({ screen }: { screen: Screen }) {
  const { t } = useTranslation(["memory"]);
  return (
    <div className="space-y-2 text-sm">
      {screen.note && <p>{screen.note}</p>}
      {screen.spans.length > 0 && (
        <ul className="space-y-1.5" aria-label={t("addSource.flagged")}>
          {screen.spans.map((s) => (
            <li key={`${s.by}:${s.quote}`} className="rounded-md border bg-muted/40 p-2">
              <blockquote className="whitespace-pre-wrap break-words">{s.quote}</blockquote>
              <p className="mt-1 text-xs text-muted-foreground">
                {t(FOUND_KEY[s.by][s.located ? "removed" : "kept"], { why: s.why })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A source the check held back. The person reads what it found, and may still add it: the bot then reads the cleaned copy and asks for each change. */
function HeldSource({
  job,
  onForce,
}: {
  job: Checks["jobs"][number];
  onForce: (id: string) => void;
}) {
  const { t } = useTranslation(["memory"]);
  return (
    <li className={`${listItem} space-y-2`}>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone="warning">{t("addSource.held")}</Badge>
        <span className="font-medium">{job.sourceTitle ?? t("addSource.aSource")}</span>
      </p>
      {job.screen && <ScreenReport screen={job.screen} />}
      <p className="text-xs text-muted-foreground">{t("addSource.heldNote")}</p>
      <Button size="xs" variant="outline" onClick={() => onForce(job.id)}>
        {t("addSource.addAnyway")}
      </Button>
    </li>
  );
}

const INGEST_STATUS_KEY = {
  pending: "memory:jobStatus.working",
  running: "memory:jobStatus.working",
  done: "memory:jobStatus.done",
  failed: "memory:jobStatus.failed",
  skipped: "memory:jobStatus.skipped",
} as const;

/** The sources added lately: held ones ask for a decision, the others link to their chat and to the source item. */
function RecentSources({ jobs, onForce }: { jobs: Checks["jobs"]; onForce: (id: string) => void }) {
  const { t } = useTranslation(["memory"]);
  const ingests = jobs.filter((j) => j.kind === "ingest");
  if (!ingests.length) return null;
  return (
    <section aria-labelledby="recent-sources" className="space-y-2">
      <h2 id="recent-sources" className="text-sm font-medium">
        {t("addSource.recent")}
      </h2>
      <ul className={list}>
        {ingests.map((j) =>
          j.status === "blocked" ? (
            <HeldSource key={j.id} job={j} onForce={onForce} />
          ) : (
            <li key={j.id} className={`${listItem} flex flex-wrap items-center gap-2 text-sm`}>
              <Badge
                tone={
                  j.status === "done" ? "success" : j.status === "failed" ? "danger" : "neutral"
                }
              >
                {t(
                  INGEST_STATUS_KEY[j.status as keyof typeof INGEST_STATUS_KEY] ??
                    INGEST_STATUS_KEY.skipped,
                )}
              </Badge>
              {j.sourceSlug ? (
                <Link
                  to="/memory/$slug"
                  params={{ slug: j.sourceSlug }}
                  className="font-medium hover:underline"
                >
                  {j.sourceTitle ?? j.sourceSlug}
                </Link>
              ) : (
                <span>{t("addSource.aSource")}</span>
              )}
              {j.conversationId && (
                <Link
                  to="/chat/{-$chatId}"
                  params={{ chatId: j.conversationId }}
                  className="text-muted-foreground hover:underline"
                >
                  {t("general.openChat")}
                </Link>
              )}
              {j.screen && j.screen.verdict !== "clean" && (
                <Badge tone="warning">{t("addSource.removed")}</Badge>
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

/** Reads a chosen file as text. Anything that is not text, or too long, is refused here with a sentence; the server checks again. */
async function readFile(f: File): Promise<{ text: string } | { error: string }> {
  const text = await f.text();
  if (text.includes("\0")) return { error: translate("memory:addSource.notText") };
  if (text.length > MAX_CHARS)
    return {
      error: translate("memory:addSource.tooLong", {
        max: MAX_CHARS.toLocaleString(intlLocale()),
      }),
    };
  return { text };
}

/** Add a source to the memory: a web page, pasted text or a file. Its text is kept unchanged; a bot reads a checked copy and writes the items it informs. */
export function AddSourcePage({
  from,
  setFrom,
}: {
  from: SourceFrom;
  setFrom: (from: SourceFrom) => void;
}) {
  const { t } = useTranslation(["memory"]);
  const navigate = useNavigate();
  const { chief } = useChief();
  const checks = useQuery({ ...memoryQueries.checks(), refetchInterval: 5000 });
  const { run, feedback, setError } = useAction();
  const [busy, setBusy] = useState(false);
  // The dropzone does not put its file in the form: the chosen file is read from here.
  const [chosen, setChosen] = useState<File>();
  const toChat = (r: Pick<IngestStarted, "conversationId">) => {
    if (r.conversationId)
      void navigate({ to: "/chat/{-$chatId}", params: { chatId: r.conversationId } });
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const title = String(f.get("title") ?? "").trim();
    const botId = String(f.get("botId") ?? "");
    const common = { ...(title && { title }), ...(botId && { botId }) };
    setBusy(true);
    void run(async () => {
      try {
        let body: object;
        if (from === "url")
          body = { kind: "url", url: String(f.get("url") ?? "").trim(), ...common };
        else if (from === "text")
          body = { kind: "text", text: String(f.get("text") ?? ""), ...common };
        else {
          const file = chosen;
          if (!file?.size) throw new Error(t("addSource.chooseFile"));
          const read = await readFile(file);
          if ("error" in read) throw new Error(read.error);
          body = { kind: "file", name: file.name, text: read.text, ...common };
        }
        const r = await call<IngestStarted>("/api/memory-ingest", "POST", body);
        if (r.status === "blocked") return; // the held source is listed below, with what the check found
        form.reset();
        setChosen(undefined);
        toChat(r);
      } finally {
        setBusy(false);
      }
    }, t("addSource.addedReading"));
  };
  const force = (id: string) =>
    void run(
      async () => toChat(await call<IngestStarted>(`/api/memory-ingest/${id}/force`, "POST", {})),
      t("addSource.added"),
    );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-6 p-4 md:p-8">
        <nav aria-label={t("general.breadcrumb")} className="text-sm text-muted-foreground">
          <Link to="/memory" className="hover:underline">
            {t("general.title")}
          </Link>{" "}
          / {t("addSource.title")}
        </nav>
        <header className="space-y-2">
          <h1>{t("addSource.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("addSource.intro")}</p>
        </header>
        <Segmented
          label={t("addSource.from")}
          value={from}
          options={SOURCE_FROM.map((value) => ({ value, label: t(TAB_KEY[value]) }))}
          onChange={(v) => {
            setError(undefined);
            setFrom(v);
          }}
        />
        <form onSubmit={submit} className="space-y-4" aria-label={t("addSource.title")}>
          {from === "url" && (
            <Input
              title={t("addSource.webAddress")}
              name="url"
              type="url"
              required
              // Not translated: the start of a web address.
              placeholder="https://"
              maxLength={2000}
            />
          )}
          {from === "text" && (
            // Plain on purpose: pasted external content, which a mention picker would get in the way of.
            <EditorField
              title={t("addSource.text")}
              name="text"
              required
              rows={12}
              maxLength={MAX_CHARS}
            />
          )}
          {from === "file" && (
            <div className="space-y-1.5">
              <span className="text-sm font-medium">{t("addSource.fileField")}</span>
              <FileUpload
                name="file"
                accept={FILE_ACCEPT}
                files={chosen ? [chosen] : []}
                onDrop={(files) => setChosen(files[0])}
                onDeleteFile={() => setChosen(undefined)}
                idle={<p className="text-sm text-muted-foreground">{t("addSource.fileIdle")}</p>}
              />
            </div>
          )}
          <Input title={t("addSource.titleField")} name="title" maxLength={160} />
          <SearchBotSelect
            label={t("addSource.reader")}
            name="botId"
            defaultValue=""
            placeholder={t("general.yourChief")}
            filters={SPECIALISTS}
          />
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy}>
              {busy ? t("addSource.checking") : t("addSource.submit")}
            </Button>
            {chief && (
              <BotIdentity
                bot={chief}
                size={20}
                className="w-auto flex-none text-muted-foreground"
              />
            )}
          </div>
          {feedback}
        </form>
        <RecentSources jobs={checks.data?.jobs ?? []} onForce={force} />
      </div>
    </div>
  );
}

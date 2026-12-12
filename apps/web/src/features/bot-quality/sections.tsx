import { Alert } from "@g4rcez/components/alert";
import { PlayIcon, TrashIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ActionHint } from "@/components/action-hint";
import { LoadMore } from "@/components/load-more";
import { Button, Input } from "@/components/ui";
import { intlLocale, t, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { chatClient, errorMessage, type Bot } from "../chat/chat-client";
import { MentionTextarea } from "../chat/mention";
import { lineDiff } from "../skills/diff";
import { relativeTime } from "../shared/relative-time";
import { Badge } from "../shared/ui";
import {
  qualityApi,
  qualityQueries,
  type BotConfigSnapshot,
  type DrivePair,
  type DrivePrompt,
  type DriveRun,
  type PairChoice,
  type PairSide,
  type Revision,
} from "./bot-quality-api";

export type SectionProps = { bot: Bot; onBotChange: (b: Bot) => void; notify: (m: string) => void };

const FIELD_KEY = {
  name: "botQuality:field.name",
  description: "botQuality:field.description",
  harness: "botQuality:field.harness",
  model: "botQuality:field.model",
  personality: "botQuality:field.personality",
  instructions: "botQuality:field.instructions",
  outputStyle: "botQuality:field.outputStyle",
  visibility: "botQuality:field.visibility",
  fallbackHarness: "botQuality:field.fallbackHarness",
  fallbackModel: "botQuality:field.fallbackModel",
  computerMode: "botQuality:field.computerMode",
  autoLearn: "botQuality:field.autoLearn",
  codeAccess: "botQuality:field.codeAccess",
  commitIdentity: "botQuality:field.commitIdentity",
  commitEmail: "botQuality:field.commitEmail",
  contextBytes: "botQuality:field.contextBytes",
  summaryMode: "botQuality:field.summaryMode",
  summaryMaxChars: "botQuality:field.summaryMaxChars",
  summaryGapBytes: "botQuality:field.summaryGapBytes",
  chatSearchLimit: "botQuality:field.chatSearchLimit",
  outputStyleId: "botQuality:field.outputStyle",
} as const;
const labelOf = (fields: string[]) =>
  [
    ...new Set(
      fields.map((f) =>
        Object.hasOwn(FIELD_KEY, f) ? t(FIELD_KEY[f as keyof typeof FIELD_KEY]) : f,
      ),
    ),
  ].join(", ");

function Failure({ error }: { error: string | undefined }) {
  return error ? <Alert theme="danger">{error}</Alert> : null;
}

/** The two texts a person edits most, compared with the version now. Everything else is named, not drawn. */
function TextChange({ label, before, after }: { label: string; before: string; after: string }) {
  if (before === after) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <pre className="max-h-56 overflow-auto rounded border bg-muted/40 p-2 text-xs whitespace-pre-wrap">
        {lineDiff(before, after).map((l, i) => (
          <span
            key={i}
            className={
              l.kind === "add"
                ? "block bg-success/15"
                : l.kind === "del"
                  ? "block bg-destructive/15 line-through"
                  : "block text-muted-foreground"
            }
          >
            {l.text || " "}
          </span>
        ))}
      </pre>
    </div>
  );
}

function RevisionRow({
  revision,
  now,
  open,
  confirming,
  busy,
  onOpen,
  onAsk,
  onCancel,
  onRestore,
}: {
  revision: Revision;
  now: BotConfigSnapshot;
  open: boolean;
  confirming: boolean;
  busy: boolean;
  onOpen: () => void;
  onAsk: () => void;
  onCancel: () => void;
  onRestore: () => void;
}) {
  const { t } = useTranslation(["botQuality"]);
  return (
    <li className="space-y-2 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t("history.version", { version: revision.version })}</span>
        {revision.current && <Badge tone="success">{t("history.now")}</Badge>}
        <span className="text-xs text-muted-foreground">{relativeTime(revision.createdAt)}</span>
        {revision.changed.length > 0 && (
          <span className="min-w-0 text-xs text-muted-foreground">
            {t("history.changed", { fields: labelOf(revision.changed) })}
          </span>
        )}
        {!revision.current && (
          <span className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" aria-expanded={open} onClick={onOpen}>
              {open ? t("history.hideChanges") : t("history.seeChanges")}
            </Button>
            {confirming ? (
              <>
                <Button size="sm" variant="ghost" onClick={onCancel}>
                  {t("history.keepCurrent")}
                </Button>
                <Button size="sm" disabled={busy} onClick={onRestore}>
                  {busy ? t("history.restoring") : t("history.confirm")}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="secondary" onClick={onAsk}>
                {t("history.restore")}
              </Button>
            )}
          </span>
        )}
      </div>
      {open && !revision.current && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">{t("history.compared")}</p>
          <TextChange
            label={t("history.instructions")}
            before={now.instructions ?? ""}
            after={revision.config.instructions ?? ""}
          />
          <TextChange
            label={t("history.personality")}
            before={now.personality ?? ""}
            after={revision.config.personality ?? ""}
          />
          {revision.config.instructions === now.instructions &&
            revision.config.personality === now.personality && (
              <p className="text-xs text-muted-foreground">
                {t("history.sameTexts", {
                  fields: labelOf(
                    Object.keys(revision.config).filter(
                      (k) =>
                        JSON.stringify(revision.config[k as keyof BotConfigSnapshot]) !==
                        JSON.stringify(now[k as keyof BotConfigSnapshot]),
                    ),
                  ),
                })}
              </p>
            )}
        </div>
      )}
    </li>
  );
}

/** Every saved version of the bot. Bringing one back makes a new version, so nothing in the history is lost. */
export function HistorySection({ bot, onBotChange, notify }: SectionProps) {
  const { t } = useTranslation(["botQuality"]);
  const qc = useQueryClient();
  const history = useInfiniteQuery(qualityQueries.revisions(bot.id));
  const [open, setOpen] = useState<number>();
  const [asking, setAsking] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (history.isPending)
    return <p className="text-sm text-muted-foreground">{t("history.loading")}</p>;
  // A later page that fails keeps what is already on screen.
  if (!history.data) return <Failure error={errorMessage(history.error)} />;
  const rows = flatItems(history.data);
  // The version the bot has now is the newest, so the first page holds it.
  const now = rows.find((r) => r.current)?.config ?? {};
  async function restore(version: number) {
    setBusy(true);
    setError(undefined);
    try {
      await qualityApi.restore(bot.id, version, bot.version);
      onBotChange(await chatClient.bot(bot.id));
      await qc.invalidateQueries({ queryKey: ["bot-quality"] });
      setAsking(undefined);
      notify(t("history.restored", { version }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 text-sm">
      <Failure error={error ?? (history.error ? errorMessage(history.error) : undefined)} />
      <ul className="divide-y">
        {rows.map((r) => (
          <RevisionRow
            key={r.version}
            revision={r}
            now={now}
            open={open === r.version}
            confirming={asking === r.version}
            busy={busy}
            onOpen={() => setOpen(open === r.version ? undefined : r.version)}
            onAsk={() => setAsking(r.version)}
            onCancel={() => setAsking(undefined)}
            onRestore={() => void restore(r.version)}
          />
        ))}
        {history.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={history.isFetchingNextPage}
            onMore={() => void history.fetchNextPage()}
          />
        )}
      </ul>
      <p className="text-xs text-muted-foreground">{t("history.older")}</p>
    </div>
  );
}

function RunAnswer({ run, label }: { run: DriveRun | undefined; label: string }) {
  const { t } = useTranslation(["botQuality"]);
  return (
    <div className="min-w-0 flex-1 basis-56 space-y-1 rounded border p-2">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{label}</span>
        {run && <span>{relativeTime(run.createdAt)}</span>}
      </p>
      {!run ? (
        <p className="text-xs text-muted-foreground">{t("tests.notRun")}</p>
      ) : run.status === "running" ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("tests.running")}
        </p>
      ) : run.status === "failed" ? (
        <p role="alert" className="text-xs text-destructive">
          {run.error || t("tests.unfinished")}
        </p>
      ) : (
        <p className="max-h-60 overflow-auto text-sm whitespace-pre-wrap">{run.answer}</p>
      )}
    </div>
  );
}

function PairAnswer({ side, label }: { side: PairSide | null; label: string }) {
  const { t } = useTranslation(["botQuality"]);
  return (
    <div className="min-w-0 flex-1 basis-56 space-y-1 rounded border p-2">
      <p className="text-xs font-medium">{label}</p>
      {!side || side.status === "running" ? (
        <p role="status" className="text-xs text-muted-foreground">
          {side ? t("tests.running") : t("tests.waiting")}
        </p>
      ) : side.status === "failed" ? (
        <p role="alert" className="text-xs text-destructive">
          {side.error || t("tests.unfinished")}
        </p>
      ) : (
        <p className="max-h-60 overflow-auto text-sm whitespace-pre-wrap">{side.answer}</p>
      )}
    </div>
  );
}

const PICKED_KEY = {
  with: "botQuality:tests.pickedWith",
  without: "botQuality:tests.pickedWithout",
  same: "botQuality:tests.pickedSame",
} as const satisfies Record<PairChoice, string>;

/** The same question asked with and without what the bot knows: two answers side by side, and which one is better. */
function PairPanel({
  pair,
  busy,
  onChoose,
}: {
  pair: DrivePair;
  busy: boolean;
  onChoose: (choice: PairChoice) => void;
}) {
  const { t } = useTranslation(["botQuality"]);
  const finished = [pair.with, pair.without].every((s) => s && s.status === "done");
  return (
    <section aria-label={t("tests.pairLabel")} className="space-y-2 rounded-lg border p-2">
      <div className="flex flex-wrap gap-2">
        <PairAnswer side={pair.with} label={t("tests.with")} />
        <PairAnswer side={pair.without} label={t("tests.withoutMemory")} />
      </div>
      {pair.chosen ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(PICKED_KEY[pair.chosen])}
        </p>
      ) : finished ? (
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label={t("tests.which")}
        >
          <span className="text-xs text-muted-foreground">{t("tests.which")}</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onChoose("with")}>
            {t("tests.with")}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onChoose("without")}>
            {t("tests.without")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChoose("same")}>
            {t("tests.same")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function PromptCard({
  prompt,
  botVersion,
  busy,
  onRun,
  onCompare,
  onChoose,
  onRemove,
}: {
  prompt: DrivePrompt;
  botVersion: number;
  busy: boolean;
  onRun: () => void;
  onCompare: () => void;
  onChoose: (pairId: string, choice: PairChoice) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation(["botQuality"]);
  const [latest, before] = prompt.runs;
  const pairRunning = [prompt.pair?.with, prompt.pair?.without].some(
    (s) => s?.status === "running",
  );
  const running = pairRunning || prompt.runs.some((r) => r.status === "running");
  return (
    <li className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{prompt.title}</p>
          <p className="text-sm text-pretty text-muted-foreground">{prompt.prompt}</p>
        </div>
        <Button size="sm" variant="secondary" disabled={busy || running} onClick={onRun}>
          <PlayIcon aria-hidden="true" />
          {running ? t("tests.running") : t("tests.run")}
        </Button>
        <Button size="sm" variant="outline" disabled={busy || running} onClick={onCompare}>
          {t("tests.compare")}
        </Button>
        <ActionHint label={t("tests.remove")}>
          <Button size="icon-xs" variant="ghost" aria-label={t("tests.remove")} onClick={onRemove}>
            <TrashIcon />
          </Button>
        </ActionHint>
      </div>
      <div className="flex flex-wrap gap-2">
        <RunAnswer
          run={latest}
          label={
            latest
              ? latest.botVersion === botVersion
                ? t("history.versionNow", { version: latest.botVersion })
                : t("history.version", { version: latest.botVersion })
              : t("tests.latest")
          }
        />
        <RunAnswer
          run={before}
          label={before ? t("history.version", { version: before.botVersion }) : t("tests.before")}
        />
      </div>
      {prompt.pair && (
        <PairPanel
          pair={prompt.pair}
          busy={busy}
          onChoose={(choice) => onChoose(prompt.pair!.pairId, choice)}
        />
      )}
    </li>
  );
}

/** Questions to ask again after changing the bot: run them, and read the new answer next to the one before. */
export function SavedTestsSection({ bot }: SectionProps) {
  const { t } = useTranslation(["botQuality", "common"]);
  const qc = useQueryClient();
  const drive = useQuery(qualityQueries.drive(bot.id));
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (drive.isPending)
    return <p className="text-sm text-muted-foreground">{t("common:loading")}</p>;
  if (drive.error || !drive.data) return <Failure error={errorMessage(drive.error)} />;
  const { items: prompts, promptLimit: limit } = drive.data;
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: ["bot-quality", "drive", bot.id] });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const canRun = prompts.length > 0 && !["fixture", "decision"].includes(bot.harness);
  return (
    <div className="space-y-4 text-sm">
      <Failure error={error} />
      {prompts.length > 0 && (
        <ul className="space-y-3">
          {prompts.map((p) => (
            <PromptCard
              key={p.id}
              prompt={p}
              botVersion={bot.version}
              busy={busy}
              onRun={() => void act(() => qualityApi.run(bot.id, p.id))}
              onCompare={() => void act(() => qualityApi.compare(bot.id, p.id))}
              onChoose={(pairId, choice) =>
                void act(() => qualityApi.choose(bot.id, pairId, choice))
              }
              onRemove={() => void act(() => qualityApi.removePrompt(bot.id, p.id))}
            />
          ))}
        </ul>
      )}
      {canRun && prompts.length > 1 && (
        <Button size="sm" disabled={busy} onClick={() => void act(() => qualityApi.run(bot.id))}>
          <PlayIcon aria-hidden="true" /> {t("tests.runAll")}
        </Button>
      )}
      {prompts.length < limit ? (
        <form
          className="space-y-2 rounded-lg border border-dashed p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await qualityApi.addPrompt(bot.id, title.trim(), text.trim());
              setTitle("");
              setText("");
            });
          }}
        >
          <Input
            title={t("tests.name")}
            value={title}
            maxLength={80}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
          <MentionTextarea
            title={t("tests.ask")}
            bots={[]}
            rows={3}
            maxLength={4000}
            required
            value={text}
            onChange={setText}
            placeholder={t("tests.askPlaceholder")}
          />
          <Button type="submit" size="sm" disabled={busy || !title.trim() || !text.trim()}>
            {t("tests.save")}
          </Button>
        </form>
      ) : (
        <p className="text-xs text-muted-foreground">{t("tests.full", { limit })}</p>
      )}
      <p className="text-xs text-pretty text-muted-foreground">{t("tests.note")}</p>
    </div>
  );
}

const oneDecimal = (n: number) =>
  new Intl.NumberFormat(intlLocale(), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    useGrouping: false,
  }).format(n);
const ms = (n: number | null) =>
  n === null
    ? "—"
    : n < 1000
      ? `${n} ms`
      : n < 60_000
        ? `${oneDecimal(n / 1000)} s`
        : `${oneDecimal(n / 60_000)} min`;

function StatList({ title, items }: { title: string; items: [string, string | number][] }) {
  return (
    <section className="min-w-0 flex-1 basis-60 space-y-1 rounded-lg border p-3">
      <h3 className="text-sm font-medium">{title}</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 text-sm">
        {items.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function PeriodStats({ botId, days }: { botId: string; days: 7 | 30 }) {
  const { t } = useTranslation(["botQuality", "common"]);
  const q = useQuery(qualityQueries.stats(botId, days));
  if (q.isPending) return <p className="text-sm text-muted-foreground">{t("common:loading")}</p>;
  if (q.error || !q.data) return <Failure error={errorMessage(q.error)} />;
  const s = q.data;
  const title = t("performance.period", { days });
  return (
    <div className="flex flex-wrap gap-3">
      <StatList
        title={title}
        items={[
          [t("performance.answers"), s.runs.total],
          [t("performance.finished"), s.runs.ok],
          [t("performance.failed"), s.runs.failed],
          [t("performance.stopped"), s.runs.cancelled],
          [t("performance.median"), ms(s.duration.medianMs)],
          [t("performance.slowest"), ms(s.duration.p90Ms)],
        ]}
      />
      <StatList
        title={t("performance.stepIn")}
        items={[
          [t("performance.youStopped"), s.stepIn.cancelledReplies],
          [t("performance.steered"), s.stepIn.steered],
          [t("performance.approvals"), s.stepIn.approvalCards],
          [t("performance.askedYou"), s.stepIn.askedYou],
          [t("performance.good"), s.feedback.up],
          [t("performance.bad"), s.feedback.down],
        ]}
      />
    </div>
  );
}

/** What the bot did lately and how often you had to step in, from its audit trail and your ratings. */
export function PerformanceSection({ bot }: SectionProps) {
  const { t } = useTranslation(["botQuality"]);
  return (
    <div className="space-y-4">
      <PeriodStats botId={bot.id} days={7} />
      <PeriodStats botId={bot.id} days={30} />
      <p className="text-xs text-pretty text-muted-foreground">{t("performance.note")}</p>
    </div>
  );
}

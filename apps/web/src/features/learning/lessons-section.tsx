import { Alert } from "@g4rcez/components/alert";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage, type Bot } from "../chat/chat-client";
import { MentionTextarea } from "../chat/mention";
import { relativeTime } from "../shared/relative-time";
import { Badge, Empty, list, listItem } from "../shared/ui";
import {
  learningApi,
  learningQueries,
  type LearningPolicy,
  type LessonAction,
  type LessonsFilter,
  type LessonView,
} from "./learning-api";

type Act = (id: string, action: LessonAction) => Promise<void>;
type Edit = (id: string, text: string) => Promise<void>;

const DROP_REASON_KEY = {
  bad_results: "learning:section.dropReason.badResults",
  unused: "learning:section.dropReason.unused",
  person: "learning:section.dropReason.person",
  superseded: "learning:section.dropReason.superseded",
  duplicate: "learning:section.dropReason.duplicate",
} as const satisfies Record<NonNullable<LessonView["dropReason"]>, string>;
const BASIS_KEY = {
  said: "learning:section.basis.said",
  repeated: "learning:section.basis.repeated",
  person: "learning:section.basis.person",
  old: "learning:section.basis.old",
} as const satisfies Record<NonNullable<LessonView["basis"]>, string>;
/** The places a lesson can stand, each read from the server on its own; the ended ones are asked for. */
const SECTIONS = [
  {
    status: "asking",
    titleKey: "learning:section.waitingYou",
    hintKey: "learning:section.waitingYouHint",
  },
  {
    status: "seeing",
    titleKey: "learning:section.waitingSecond",
    hintKey: "learning:section.waitingSecondHint",
  },
  { status: "trial", titleKey: "learning:section.trial", hintKey: "learning:section.trialHint" },
  { status: "kept", titleKey: "learning:section.kept", hintKey: "learning:section.keptHint" },
] as const;
const ENDED = (l: LessonView) =>
  l.status === "dropped" || l.status === "rejected" || l.status === "expired";

function LessonRow({
  lesson,
  bots,
  busy,
  onAct,
  onEdit,
}: {
  lesson: LessonView;
  bots: Bot[];
  busy: boolean;
  onAct: Act;
  onEdit: Edit;
}) {
  const { t } = useTranslation(["learning", "common"]);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(lesson.text);
  const proof = lesson.evidence[0];
  const canEdit = lesson.skillName === null && lesson.status !== "dropped" && !ENDED(lesson);
  return (
    <li className={listItem}>
      <div className="space-y-1.5">
        {editing ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void onEdit(lesson.id, text.trim()).then(() => setEditing(false));
            }}
          >
            <MentionTextarea
              title={t("section.lesson")}
              bots={bots}
              rows={2}
              maxLength={300}
              required
              value={text}
              onChange={setText}
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={busy || !text.trim() || text.trim() === lesson.text}
              >
                {t("common:save")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setText(lesson.text);
                  setEditing(false);
                }}
              >
                {t("common:cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="min-w-0 font-medium text-pretty">{lesson.text}</p>
            <div className="flex items-center gap-1.5">
              {lesson.scope === "always" && <Badge>{t("section.always")}</Badge>}
              {lesson.skillName && <Badge tone="info">{t("skill")}</Badge>}
              {lesson.kind === "procedure" && !lesson.skillName && (
                <Badge tone="warning">{t("section.steps")}</Badge>
              )}
            </div>
          </div>
        )}
        {proof && (
          <p className="text-xs text-muted-foreground">
            {t("section.youWrote", { quote: proof.quote, day: proof.day })}
            {lesson.seen.chats > 1 || lesson.seen.days > 1
              ? t("section.seen", { chats: lesson.seen.chats, days: lesson.seen.days })
              : ""}
          </p>
        )}
        {lesson.basis && lesson.status !== "candidate" && (
          <p className="text-xs text-muted-foreground">{t(BASIS_KEY[lesson.basis])}</p>
        )}
        {lesson.status === "candidate" && lesson.basis && (
          <p className="text-xs text-muted-foreground">
            {t(BASIS_KEY[lesson.basis])}
            {lesson.kind === "procedure" ? ` ${t("section.isSteps")}` : ""}
          </p>
        )}
        {lesson.results && lesson.status !== "dropped" && (
          <p className="text-xs text-pretty">{lesson.results.reason}</p>
        )}
        {ENDED(lesson) && (
          <p className="text-xs text-muted-foreground">
            {lesson.status === "expired"
              ? t("section.expired")
              : lesson.status === "rejected"
                ? t("section.rejected")
                : lesson.dropReason
                  ? t(DROP_REASON_KEY[lesson.dropReason])
                  : t("section.dropped")}{" "}
            {relativeTime(lesson.updatedAt)}
          </p>
        )}
        {!editing && (
          <div className="flex flex-wrap gap-2 pt-1">
            {lesson.status === "candidate" && lesson.kind === "rule" && (
              <Button
                size="sm"
                type="button"
                disabled={busy}
                onClick={() => void onAct(lesson.id, "accept")}
              >
                {t("section.start")}
              </Button>
            )}
            {lesson.status === "candidate" && (
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void onAct(lesson.id, "reject")}
              >
                {t("section.turnDown")}
              </Button>
            )}
            {lesson.status === "trial" && (
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void onAct(lesson.id, "keep")}
              >
                {t("section.keep")}
              </Button>
            )}
            {(lesson.status === "trial" || lesson.status === "kept") && (
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void onAct(lesson.id, "drop")}
              >
                {t("section.drop")}
              </Button>
            )}
            {lesson.status === "dropped" && (
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void onAct(lesson.id, "restore")}
              >
                {t("bringBack")}
              </Button>
            )}
            {canEdit && (
              <Button
                size="sm"
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                {t("common:edit")}
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function LessonGroup({
  filter,
  count,
  title,
  hint,
  bots,
  busy,
  onAct,
  onEdit,
}: {
  filter: LessonsFilter;
  /** How many stand here, which the loaded pages do not say. */
  count: number;
  title: string;
  hint: string;
  bots: Bot[];
  busy: boolean;
  onAct: Act;
  onEdit: Edit;
}) {
  const query = useInfiniteQuery({ ...learningQueries.lessons(filter), enabled: count > 0 });
  const lessons = flatItems(query.data);
  if (!count) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <div>
        <h3 className="text-sm font-medium">
          {title} <span className="font-normal text-muted-foreground">({count})</span>
        </h3>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {query.error && <Alert theme="danger">{errorMessage(query.error)}</Alert>}
      <ul className={list}>
        {lessons.map((l) => (
          <LessonRow key={l.id} lesson={l} bots={bots} busy={busy} onAct={onAct} onEdit={onEdit} />
        ))}
        {query.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={query.isFetchingNextPage}
            onMore={() => void query.fetchNextPage()}
          />
        )}
      </ul>
    </section>
  );
}

const STRICTNESS = [
  { value: "strict", labelKey: "learning:section.strict" },
  { value: "normal", labelKey: "learning:section.normal" },
  { value: "loose", labelKey: "learning:section.loose" },
] as const;

function PolicyForm({
  policy,
  onChange,
}: {
  policy: LearningPolicy;
  onChange: (p: Partial<LearningPolicy>) => void;
}) {
  const { t } = useTranslation(["learning"]);
  return (
    <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label={t("section.policy")}>
      <Select
        title={t("section.batch")}
        required={false}
        value={policy.batch}
        onChange={(e) => onChange({ batch: e.target.value as LearningPolicy["batch"] })}
        options={[
          { value: "daily", label: t("section.daily") },
          { value: "off", label: t("section.onAsk") },
        ]}
      />
      <Select
        title={t("section.forget")}
        required={false}
        value={policy.forget}
        onChange={(e) => onChange({ forget: e.target.value as LearningPolicy["forget"] })}
        options={[
          { value: "on", label: t("section.forgetOn") },
          { value: "off", label: t("section.forgetOff") },
        ]}
      />
      <Select
        title={t("section.tidy")}
        required={false}
        value={policy.tidy}
        onChange={(e) => onChange({ tidy: e.target.value as LearningPolicy["tidy"] })}
        options={[
          { value: "weekly", label: t("section.weekly") },
          { value: "off", label: t("section.never") },
        ]}
      />
      <Select
        title={t("section.strictness")}
        required={false}
        value={policy.strictness}
        onChange={(e) => onChange({ strictness: e.target.value as LearningPolicy["strictness"] })}
        options={STRICTNESS.map((s) => ({ value: s.value, label: t(s.labelKey) }))}
      />
    </div>
  );
}

/**
 * What a bot learned from its owner: the lessons by where they stand, with the person's own words as evidence and the say over each,
 * a "read my chats now" button, and what may happen by itself (docs/decisions/lessons.md).
 */
export function LessonsSection({ bot, bots }: { bot: Bot; bots: Bot[] }) {
  const { t } = useTranslation(["learning"]);
  const qc = useQueryClient();
  const countsQuery = useQuery(learningQueries.lessonCounts(bot.id));
  const policyQuery = useQuery(learningQueries.policy());
  const overviewQuery = useQuery(learningQueries.overview(bot.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [showEnded, setShowEnded] = useState(false);
  const counts = countsQuery.data;
  const overview = overviewQuery.data;
  const last = overview?.items[0];
  const reading = last?.status === "running";
  const refresh = () => qc.invalidateQueries({ queryKey: ["learning"] });
  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      await work();
      if (done) setStatus(done);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      await refresh();
    }
  };
  const cooling = overview?.runNowAfter && new Date(overview.runNowAfter).getTime() > Date.now();
  const off = bot.autoLearn === "off";
  const group = {
    bots,
    busy,
    onAct: (id: string, action: LessonAction) => run(() => learningApi.act(id, action)),
    onEdit: (id: string, text: string) => run(() => learningApi.edit(id, text)),
  };
  return (
    <div className="space-y-5">
      {(error || countsQuery.error) && (
        <Alert theme="danger">{error ?? errorMessage(countsQuery.error)}</Alert>
      )}
      <p role="status" className="text-xs empty:hidden">
        {status}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          type="button"
          disabled={busy || reading || off || Boolean(cooling)}
          onClick={() => void run(() => learningApi.runNow(bot.id), t("section.readingStarted"))}
        >
          {reading ? t("section.reading") : t("section.readNow")}
        </Button>
        <p className="min-w-0 text-xs text-muted-foreground">
          {off
            ? t("section.off")
            : cooling
              ? t("section.openAgain", { when: relativeTime(overview!.runNowAfter!) })
              : last
                ? `${t("section.lastRead", { when: relativeTime(last.startedAt) })}${last.detail ? `: ${last.detail}` : ""}`
                : t("section.schedule")}
        </p>
      </div>
      {policyQuery.data && (
        <PolicyForm
          policy={policyQuery.data}
          onChange={(patch) => void run(() => learningApi.setPolicy(patch), t("section.saved"))}
        />
      )}
      {counts && Object.values(counts).every((n) => n === 0) && <Empty>{t("section.empty")}</Empty>}
      {SECTIONS.map((s) => (
        <LessonGroup
          key={s.status}
          filter={{ bot: bot.id, status: s.status }}
          count={counts?.[s.status] ?? 0}
          title={t(s.titleKey)}
          hint={t(s.hintKey)}
          {...group}
        />
      ))}
      {counts && counts.dropped > 0 && (
        <div className="space-y-2">
          <Button
            size="sm"
            type="button"
            variant="outline"
            aria-expanded={showEnded}
            onClick={() => setShowEnded(!showEnded)}
          >
            {t(showEnded ? "section.hideEnded" : "section.showEnded", { number: counts.dropped })}
          </Button>
          {showEnded && (
            <LessonGroup
              filter={{ bot: bot.id, status: "dropped" }}
              count={counts.dropped}
              title={t("section.ended")}
              hint={t("section.endedHint")}
              {...group}
            />
          )}
        </div>
      )}
    </div>
  );
}

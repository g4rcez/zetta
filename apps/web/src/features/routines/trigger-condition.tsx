import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { callPage } from "@/lib/page";

import { call, errorMessage } from "../chat/chat-client";
import { MentionTextarea } from "../chat/mention";
import { relativeTime } from "../shared/relative-time";
import { Badge, Empty } from "../shared/ui";

type TriggerKind = "webhook" | "gmail" | "home_assistant" | "event";
/** The longest condition the server keeps. */
const CONDITION_MAX = 500;
/** What a condition is tried on: a saved trigger, or one that is still being filled in (`undefined` while it is incomplete). */
export type ConditionTarget =
  | { triggerId: string }
  | { trigger: Record<string, unknown> | undefined };

type TestResult = {
  eventId: string;
  receivedAt: string;
  excerpt: string;
  check: "match" | "no_match" | "failed";
  outcome: "start" | "skip";
  reason: string;
};
type TestAnswer = { state: "tested" | "no_events"; results: TestResult[] };
const CHECK = {
  match: { labelKey: "routines:triggers.condition.start", tone: "success" },
  no_match: { labelKey: "routines:triggers.condition.skip", tone: "neutral" },
  failed: { labelKey: "routines:triggers.condition.failed", tone: "warning" },
} as const satisfies Record<
  TestResult["check"],
  { labelKey: string; tone: "success" | "neutral" | "warning" }
>;
/** How to make a first event arrive, by kind. A webhook that is not saved yet has no address to call. */
const NO_EVENTS_KEY = {
  webhook: "routines:triggers.condition.noEvents.webhook",
  gmail: "routines:triggers.condition.noEvents.gmail",
  home_assistant: "routines:triggers.condition.noEvents.homeAssistant",
  event: "routines:triggers.condition.noEvents.event",
} as const satisfies Record<TriggerKind, string>;

/** For each of the trigger's last events: whether this condition would have started the routine, and why in one line. */
function ConditionResults({
  answer,
  kind,
  saved,
}: {
  answer: TestAnswer;
  kind: TriggerKind;
  saved: boolean;
}) {
  const { t } = useTranslation(["routines"]);
  if (answer.state === "no_events")
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {t(
          kind === "webhook" && !saved
            ? "routines:triggers.condition.noEvents.webhookNew"
            : NO_EVENTS_KEY[kind],
        )}
      </p>
    );
  return (
    <section aria-label={t("triggers.condition.results")} className="space-y-1">
      <p className="text-xs text-muted-foreground">{t("triggers.condition.resultsIntro")}</p>
      <ul className="space-y-1">
        {answer.results.map((r) => (
          <li key={r.eventId} className="min-w-0 space-y-1 rounded-md border bg-card p-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={CHECK[r.check].tone}>{t(CHECK[r.check].labelKey)}</Badge>
              <span className="text-muted-foreground">{relativeTime(r.receivedAt)}</span>
            </div>
            {r.reason && <p>{r.reason}</p>}
            <p className="break-all text-muted-foreground">{r.excerpt}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The condition of a trigger in the person's own words, with a test that tries it on the events the trigger already received.
 * The test changes nothing, so it can be used before saving.
 */
export function ConditionField({
  routineId,
  kind,
  target,
  value,
  onChange,
}: {
  routineId: string;
  kind: TriggerKind;
  target: ConditionTarget;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation(["routines"]);
  const [testing, setTesting] = useState(false);
  const [answer, setAnswer] = useState<TestAnswer>();
  const [error, setError] = useState<string>();
  const saved = "triggerId" in target;
  const ready = saved || target.trigger !== undefined;
  async function test() {
    setTesting(true);
    setError(undefined);
    try {
      setAnswer(
        await call<TestAnswer>(`/api/routines/${routineId}/triggers/test`, "POST", {
          ...target,
          condition: value.trim(),
        }),
      );
    } catch (e) {
      setAnswer(undefined);
      setError(errorMessage(e));
    } finally {
      setTesting(false);
    }
  }
  return (
    <div className="space-y-2">
      <MentionTextarea
        title={t("triggers.condition.label")}
        placeholder={t("triggers.condition.placeholder")}
        value={value}
        onChange={(text) => onChange(text.slice(0, CONDITION_MAX))}
        rows={2}
      />
      <p className="text-xs text-muted-foreground">{t("triggers.condition.hint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={testing || !value.trim() || !ready}
          onClick={() => void test()}
        >
          {t(testing ? "triggers.condition.testing" : "triggers.condition.test")}
        </Button>
        {!ready && value.trim() && (
          <span className="text-xs text-muted-foreground">
            {t("triggers.condition.needsTrigger")}
          </span>
        )}
      </div>
      {error && <Alert theme="danger">{error}</Alert>}
      {answer && <ConditionResults answer={answer} kind={kind} saved={saved} />}
    </div>
  );
}

/** The condition of a saved trigger: shown in one line, and edited, tested and saved in place. */
export function TriggerCondition({
  routineId,
  trigger,
  onSaved,
}: {
  routineId: string;
  trigger: { id: string; kind: TriggerKind; condition?: string };
  onSaved: () => Promise<unknown> | void;
}) {
  const { t } = useTranslation(["routines", "common"]);
  const current = trigger.condition ?? "";
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function save(condition: string) {
    setSaving(true);
    setError(undefined);
    try {
      await call(`/api/routines/${routineId}/triggers/${trigger.id}`, "PUT", { condition });
      await onSaved();
      setDraft(undefined);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  if (draft === undefined)
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {current && (
          <span className="min-w-0 break-words">
            {t("triggers.condition.onlyWhen", { condition: current })}
          </span>
        )}
        <Button size="xs" variant="ghost" onClick={() => setDraft(current)}>
          {t(current ? "triggers.condition.edit" : "triggers.condition.addOne")}
        </Button>
      </div>
    );
  return (
    <div className="space-y-2 rounded-md border p-2">
      <ConditionField
        routineId={routineId}
        kind={trigger.kind}
        target={{ triggerId: trigger.id }}
        value={draft}
        onChange={setDraft}
      />
      {error && <Alert theme="danger">{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          disabled={saving || draft.trim() === current}
          onClick={() => void save(draft.trim())}
        >
          {t(saving ? "triggers.condition.saving" : "triggers.condition.save")}
        </Button>
        <Button size="xs" variant="ghost" disabled={saving} onClick={() => setDraft(undefined)}>
          {t("common:cancel")}
        </Button>
      </div>
    </div>
  );
}

type TriggerEvent = {
  id: string;
  excerpt: string;
  state:
    | "received"
    | "checking"
    | "waiting"
    | "started"
    | "skipped_condition"
    | "skipped_limit"
    | "skipped_off";
  verdict: "none" | "match" | "no_match" | "unchecked";
  reason: string;
  receivedAt: string;
};
const STATE = {
  received: { labelKey: "routines:triggers.events.state.received", tone: "neutral" },
  checking: { labelKey: "routines:triggers.events.state.checking", tone: "neutral" },
  waiting: { labelKey: "routines:triggers.events.state.waiting", tone: "neutral" },
  started: { labelKey: "routines:triggers.events.state.started", tone: "success" },
  skipped_condition: {
    labelKey: "routines:triggers.events.state.skipped_condition",
    tone: "neutral",
  },
  skipped_limit: { labelKey: "routines:triggers.events.state.skipped_limit", tone: "warning" },
  skipped_off: { labelKey: "routines:triggers.events.state.skipped_off", tone: "neutral" },
} as const satisfies Record<
  TriggerEvent["state"],
  { labelKey: string; tone: "success" | "neutral" | "warning" }
>;
const VERDICT_KEY = {
  match: "routines:triggers.events.verdict.match",
  no_match: "routines:triggers.events.verdict.no_match",
  unchecked: "routines:triggers.events.verdict.unchecked",
} as const satisfies Record<Exclude<TriggerEvent["verdict"], "none">, string>;
/** Events shown under a trigger: the server keeps about this many. */
const EVENTS_SHOWN = 20;

function TriggerEventList({ routineId, triggerId }: { routineId: string; triggerId: string }) {
  const { t } = useTranslation(["routines"]);
  const events = useQuery({
    queryKey: ["routines", routineId, "triggers", triggerId, "events"],
    queryFn: () =>
      callPage<TriggerEvent>(`/api/routines/${routineId}/triggers/${triggerId}/events`, {
        limit: EVENTS_SHOWN,
      }),
  });
  if (events.isError) return <Alert theme="danger">{t("triggers.events.loadError")}</Alert>;
  if (!events.data) return null;
  if (events.data.items.length === 0) return <Empty>{t("triggers.events.empty")}</Empty>;
  return (
    <ul aria-label={t("triggers.events.title")} className="space-y-1">
      {events.data.items.map((e) => (
        <li key={e.id} className="min-w-0 space-y-1 rounded-md border p-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATE[e.state].tone}>{t(STATE[e.state].labelKey)}</Badge>
            {e.verdict !== "none" && (
              <Badge tone={e.verdict === "unchecked" ? "warning" : "neutral"}>
                {t(VERDICT_KEY[e.verdict])}
              </Badge>
            )}
            <span className="text-muted-foreground">{relativeTime(e.receivedAt)}</span>
          </div>
          {e.reason && <p>{e.reason}</p>}
          <p className="break-all text-muted-foreground">{e.excerpt}</p>
        </li>
      ))}
    </ul>
  );
}

/** The last events a trigger received and what became of each: started the routine, waits for its burst, or was skipped and why. */
export function TriggerEvents({ routineId, triggerId }: { routineId: string; triggerId: string }) {
  const { t } = useTranslation(["routines"]);
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t(open ? "triggers.events.hide" : "triggers.events.show")}
      </Button>
      {open && <TriggerEventList routineId={routineId} triggerId={triggerId} />}
    </div>
  );
}

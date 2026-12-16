import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  BRIEF_EVERY_HOURS_MAX,
  BRIEF_TIME,
  briefScheduleIssue,
  briefTimesOfDay,
  DEFAULT_BRIEF,
  type BriefSchedule,
} from "@zetta/core/brief";
import { Button, Checkbox, Input, Radiobox, Select } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { errorMessage } from "../chat/chat-client";
import { Section } from "../preferences/section";
import { briefApi, briefQueries } from "./brief-api";

/** Monday first, as a week reads at work. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

/** The name of a weekday (0 = Sunday) in the reader's language. 2023-01-01 was a Sunday. */
const dayName = (day: number) =>
  new Intl.DateTimeFormat(intlLocale(), { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2023, 0, 1 + day)),
  );

/**
 * When the Chief writes the brief: what waits on you, what your bots are handling, what finished and what failed, in one message. Saved on
 * the account and read on the clock of the timezone in the profile.
 */
export function BriefSection() {
  const { t } = useTranslation(["brief"]);
  const qc = useQueryClient();
  const { data, error } = useQuery(briefQueries.schedule());
  const [draft, setDraft] = useState<BriefSchedule>(DEFAULT_BRIEF);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setDraft(data.schedule);
  }, [data]);
  // Until the real schedule has loaded the draft only holds the defaults: saving it would overwrite the person's schedule.
  const ready = data !== undefined;
  const issue = briefScheduleIssue(draft);
  const on = draft.mode === "on";

  async function save() {
    setBusy(true);
    try {
      qc.setQueryData(briefQueries.schedule().queryKey, await briefApi.saveSchedule(draft));
      toast.success(t("schedule.saved"));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="brief" title={t("schedule.title")} description={t("schedule.description")}>
      {error && <Alert theme="danger">{errorMessage(error)}</Alert>}
      <fieldset className="space-y-2" disabled={!ready}>
        <legend className="text-sm font-medium">{t("schedule.mode")}</legend>
        <Radiobox
          name="brief-mode"
          checked={on}
          onChange={() => setDraft({ ...draft, mode: "on" })}
        >
          {t("schedule.on")}
        </Radiobox>
        <Radiobox
          name="brief-mode"
          checked={!on}
          onChange={() => setDraft({ ...draft, mode: "off" })}
        >
          {t("schedule.off")}
        </Radiobox>
      </fieldset>
      <fieldset className="space-y-2" disabled={!on || !ready}>
        <legend className="text-sm font-medium">{t("schedule.days")}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {WEEK.map((day) => (
            <Checkbox
              key={day}
              name={`brief-day-${day}`}
              checked={draft.days.includes(day)}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  days: e.target.checked
                    ? [...draft.days, day].sort((a, b) => a - b)
                    : draft.days.filter((d) => d !== day),
                })
              }
            >
              {dayName(day)}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <div className="grid max-w-md gap-3 sm:grid-cols-2">
        <Input
          title={t("schedule.at")}
          name="brief-at"
          type="time"
          disabled={!on || !ready}
          value={draft.at}
          onChange={(e) => setDraft({ ...draft, at: e.target.value })}
        />
        <Select
          title={t("schedule.every")}
          name="brief-every"
          disabled={!on || !ready}
          value={String(draft.everyHours)}
          onChange={(e) => setDraft({ ...draft, everyHours: Number(e.target.value) })}
          options={Array.from({ length: BRIEF_EVERY_HOURS_MAX + 1 }, (_, h) => ({
            value: String(h),
            label: h === 0 ? t("schedule.onceADay") : t("schedule.everyHours", { count: h }),
          }))}
        />
      </div>
      {ready && on && !issue && BRIEF_TIME.test(draft.at) && (
        <p className="text-sm text-muted-foreground">
          {t("schedule.preview", {
            times: briefTimesOfDay(draft).join(", "),
            timezone: data.timezone,
          })}
        </p>
      )}
      {issue && <Alert theme="warn">{t(`schedule.issue.${issue}`)}</Alert>}
      <p className="text-xs text-muted-foreground">{t("schedule.quiet")}</p>
      <Button disabled={busy || issue !== null || !ready} onClick={() => void save()}>
        {t("schedule.save")}
      </Button>
    </Section>
  );
}

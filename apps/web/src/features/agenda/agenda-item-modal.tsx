import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { Button, Checkbox, Input, Select } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { MentionTextarea } from "../chat/mention";

import { errorMessage } from "../chat/chat-client";
import { ConfirmButton, Modal } from "../shared/ui";
import { agendaApi, type AgendaDraft, type AgendaItem, type AgendaKind } from "./agenda-api";
import { KIND_KEY } from "./agenda-kinds";
import { Alert } from "@g4rcez/components/alert";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";

const pad = (n: number) => String(n).padStart(2, "0");
const localDateTime = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** All-day items are stored at UTC midnight (as Google does); the form works with the calendar date itself. */
const utcDate = (iso: string) => iso.slice(0, 10);
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const REMIND = [
  { value: "start", labelKey: "agenda:item.remind.start", before: 0 },
  { value: "10m", labelKey: "agenda:item.remind.tenMinutes", before: 10 * 60_000 },
  { value: "1h", labelKey: "agenda:item.remind.oneHour", before: 3_600_000 },
  { value: "1d", labelKey: "agenda:item.remind.oneDay", before: 86_400_000 },
  { value: "none", labelKey: "agenda:item.remind.none", before: -1 },
] as const;
const EDIT_KEY = {
  event: "agenda:item.editEvent",
  task: "agenda:item.editTask",
  reminder: "agenda:item.editReminder",
  note: "agenda:item.editNote",
} as const satisfies Record<AgendaKind, string>;

function remindChoice(item: AgendaItem | undefined, kind: AgendaKind) {
  if (!item) return kind === "task" || kind === "reminder" ? "start" : "none";
  if (!item.remindAt) return "none";
  const diff = new Date(item.startAt).getTime() - new Date(item.remindAt).getTime();
  return REMIND.find((r) => r.before === diff)?.value ?? "keep";
}

export function AgendaItemModal({
  item,
  at,
  syncEnabled,
  onClose,
  onSaved,
  onError,
}: {
  item?: AgendaItem | undefined;
  at?: Date | undefined;
  syncEnabled: boolean;
  onClose: () => void;
  onSaved: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["agenda", "common"]);
  const tf = useTimeFormat();
  const start = item
    ? new Date(item.startAt)
    : (at ?? new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000));
  const [kind, setKind] = useState<AgendaKind>(item?.kind ?? "task");
  const [allDay, setAllDay] = useState(item?.allDay ?? false);
  const [remind, setRemind] = useState<string>(remindChoice(item, item?.kind ?? "task"));
  const [toGoogle, setToGoogle] = useState(item?.syncToGoogle ?? false);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string>();
  const readOnly = item?.source === "google" && !syncEnabled;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "").trim();
    const startAt = allDay ? new Date(`${s("startDate")}T00:00:00Z`) : new Date(s("start"));
    const endRaw = allDay ? s("endDate") : s("end");
    const endAt = endRaw
      ? allDay
        ? new Date(new Date(`${endRaw}T00:00:00Z`).getTime() + 86_400_000)
        : new Date(endRaw)
      : null;
    if (Number.isNaN(startAt.getTime())) {
      setLocal(t("item.pickStart"));
      return;
    }
    if (endAt && endAt.getTime() < startAt.getTime()) {
      setLocal(t("item.endAfterStart"));
      return;
    }
    const r = REMIND.find((x) => x.value === remind);
    const remindAt =
      remind === "keep"
        ? undefined
        : !r || r.before < 0
          ? null
          : new Date(startAt.getTime() - r.before).toISOString();
    const draft: AgendaDraft = {
      kind,
      title: s("title"),
      description: s("description"),
      location: s("location"),
      allDay,
      startAt: startAt.toISOString(),
      endAt: endAt?.toISOString() ?? null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(remindAt !== undefined ? { remindAt } : {}),
      ...(syncEnabled ? { syncToGoogle: toGoogle } : {}),
    };
    setBusy(true);
    setLocal(undefined);
    try {
      // A Google event that is not synced any more keeps its details; only the local reminder can change.
      if (item && readOnly)
        await agendaApi.update(item.id, item.version, remindAt !== undefined ? { remindAt } : {});
      else if (item) await agendaApi.update(item.id, item.version, draft);
      else await agendaApi.create(draft);
      onSaved();
      onClose();
    } catch (x) {
      setLocal(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      onSaved();
      onClose();
    } catch (x) {
      onError(errorMessage(x));
    } finally {
      setBusy(false);
    }
  };

  const endValue = item?.endAt
    ? item.allDay
      ? utcDate(new Date(new Date(item.endAt).getTime() - 86_400_000).toISOString())
      : localDateTime(new Date(item.endAt))
    : "";
  return (
    <Modal title={item ? t(EDIT_KEY[item.kind]) : t("item.add")} onClose={onClose}>
      <form
        onSubmit={(e) => void submit(e)}
        className="space-y-3"
        aria-label={item ? t("item.editLabel") : t("item.newLabel")}
      >
        {item?.source === "bot" && (
          <p className="text-xs text-muted-foreground">
            {item.conversationId ? (
              <Trans
                t={t}
                i18nKey="item.byBotIn"
                components={{
                  conversation: (
                    <Link
                      to="/chat/{-$chatId}"
                      params={{ chatId: item.conversationId }}
                      className="underline"
                    />
                  ),
                }}
              />
            ) : (
              t("item.byBot")
            )}
          </p>
        )}
        {item?.source === "google" && (
          <p className="text-xs text-muted-foreground">
            {t("item.fromGoogle")}
            {` ${readOnly ? t("item.turnOnSync") : t("item.sentBack")}`}
          </p>
        )}
        {item?.syncState === "error" && (
          <Alert theme="danger">{item.syncError || t("item.syncFailed")}</Alert>
        )}
        <Select
          title={t("item.type")}
          required
          value={kind}
          disabled={readOnly}
          onChange={(e) => {
            const k = e.target.value as AgendaKind;
            setKind(k);
            if (!item) setRemind(k === "task" || k === "reminder" ? "start" : "none");
          }}
          options={(Object.keys(KIND_KEY) as AgendaKind[]).map((k) => ({
            value: k,
            label: t(KIND_KEY[k]),
          }))}
        />
        <Input
          title={t("item.name")}
          name="title"
          required
          maxLength={200}
          defaultValue={item?.title ?? ""}
          disabled={readOnly}
          placeholder={t("item.namePlaceholder")}
          autoFocus
        />
        <Checkbox
          checked={allDay}
          disabled={readOnly}
          onChange={(e) => setAllDay(e.target.checked)}
        >
          {t("allDay")}
        </Checkbox>
        <div className="grid gap-3 sm:grid-cols-2">
          {allDay ? (
            <>
              <Input
                key="sd"
                title={t("item.date")}
                name="startDate"
                type="date"
                required
                disabled={readOnly}
                defaultValue={item?.allDay ? utcDate(item.startAt) : localDate(start)}
              />
              <Input
                key="ed"
                title={t("item.until")}
                name="endDate"
                type="date"
                required={false}
                disabled={readOnly}
                defaultValue={item?.allDay ? endValue : ""}
              />
            </>
          ) : (
            <>
              <Input
                key="s"
                title={t("item.starts")}
                name="start"
                type="datetime-local"
                required
                disabled={readOnly}
                defaultValue={localDateTime(start)}
              />
              <Input
                key="e"
                title={t("item.ends")}
                name="end"
                type="datetime-local"
                required={false}
                disabled={readOnly}
                defaultValue={item && !item.allDay ? endValue : ""}
              />
            </>
          )}
        </div>
        <Select
          title={t("item.remindMe")}
          required={false}
          value={remind}
          onChange={(e) => setRemind(e.target.value)}
          options={[
            ...(remind === "keep"
              ? [
                  {
                    value: "keep",
                    label: t("item.remind.keep", { when: formatDateTime(item!.remindAt!, tf) }),
                  },
                ]
              : []),
            ...REMIND.map((r) => ({ value: r.value, label: t(r.labelKey) })),
          ]}
        />
        <Input
          title={t("item.location")}
          name="location"
          required={false}
          maxLength={200}
          disabled={readOnly}
          defaultValue={item?.location ?? ""}
        />
        <MentionTextarea
          title={t("item.notes")}
          name="description"
          required={false}
          rows={3}
          maxLength={4000}
          disabled={readOnly}
          defaultValue={item?.description ?? ""}
        />
        {syncEnabled && (
          <Checkbox
            checked={toGoogle}
            disabled={Boolean(item?.googleEventId)}
            onChange={(e) => setToGoogle(e.target.checked)}
          >
            {item?.googleEventId ? t("onGoogle") : t("item.addToGoogle")}
          </Checkbox>
        )}
        {local && (
          <p role="alert" className="text-sm text-destructive">
            {local}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex gap-2">
            {item && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void act(() => agendaApi.complete(item.id, item.status !== "done"))}
              >
                {item.status === "done" ? t("item.reopen") : t("item.markDone")}
              </Button>
            )}
            {item && (
              <ConfirmButton
                label={t("common:delete")}
                question={item.googleEventId ? t("item.deleteBoth") : t("item.deleteQuestion")}
                confirmLabel={t("common:delete")}
                variant="destructive"
                onConfirm={() => act(() => agendaApi.remove(item.id))}
              />
            )}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t("common:cancel")}
            </Button>
            <Button type="submit" size="sm" loading={busy} disabled={busy}>
              {item ? t("common:save") : t("item.addButton")}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

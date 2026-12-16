import { useState } from "react";
import { ShieldWarningIcon } from "@phosphor-icons/react";

import { BotIdentity } from "@/components/bot-identity";
import { Button, Checkbox, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { countryName, formatPhone } from "../phone/format";
import { relativeTime } from "../shared/relative-time";
import { ActionKindLines } from "./action-kind-lines";
import type { Bot } from "./chat-client";

/** What the server keeps in the card of a paused plugin call (apps/server/src/modules/chat/service.ts, kind tool_resume). */
export type PausedCallPatch = {
  plugin: string;
  title?: string;
  pause: {
    requestId: string;
    mode: "approval" | "input";
    tool: string;
    message: string;
    input?: string;
    /** A mail the call sends, in full (the mailbox plugin): shown as a mail, not as JSON. */
    mail?: { from: string; to: string[]; subject: string; text: string };
    /** A phone call the approval places (the phone plugin): shown as a call, not as JSON. `costPerMinute` only when the server knows a rate. */
    phone?: {
      to: string;
      country: string;
      briefing: string;
      maxMinutes: number;
      voicemail: "hang_up" | "leave_message";
      costPerMinute?: string;
    };
    fields?: {
      key: string;
      label: string;
      type: "string" | "number" | "boolean";
      required: boolean;
    }[];
    expiresAt: number;
  };
};
export type FormAnswer = Record<string, string | number | boolean>;

/** The answer to send for the typed form values, or why it is not ready. A blank optional field is left out. */
export function buildAnswer(
  fields: NonNullable<PausedCallPatch["pause"]["fields"]>,
  values: Record<string, string | boolean>,
): { answer: FormAnswer } | { missing: string } {
  const answer: FormAnswer = {};
  for (const f of fields) {
    const v = values[f.key];
    if (f.type === "boolean") {
      answer[f.key] = v === true;
      continue;
    }
    const text = typeof v === "string" ? v.trim() : "";
    if (!text) {
      if (f.required) return { missing: f.label };
      continue;
    }
    if (f.type === "number") {
      const n = Number(text);
      if (!Number.isFinite(n)) return { missing: f.label };
      answer[f.key] = n;
    } else answer[f.key] = text;
  }
  return { answer };
}

/**
 * A tool of a connected service stopped to ask the person: either to approve one call (the exact input is shown) or to fill a form.
 * Nothing runs until they answer; "Decline" tells the service no. The texts come from the service, so they are shown as plain text.
 */
export function ToolPauseCard({
  asker,
  patch,
  kinds,
  expiresAt,
  busy,
  error,
  onDecide,
}: {
  asker?: Pick<Bot, "id" | "name"> | undefined;
  patch: PausedCallPatch;
  /** The kinds of action of the call (`@zetta/core/action-kinds`), said in words under the title. */
  kinds?: readonly string[] | undefined;
  expiresAt?: string | undefined;
  busy: boolean;
  error?: string | undefined;
  onDecide: (approve: boolean, answer?: FormAnswer) => void;
}) {
  const { t } = useTranslation(["chat"]);
  const { pause } = patch;
  const mail = pause.mail;
  const phone = pause.phone;
  const fields = pause.fields ?? [];
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [problem, setProblem] = useState<string>();
  const now = Date.now();
  const left = expiresAt ? relativeTime(expiresAt, now) : "";
  // What `relativeTime` says for "no time at all", in the language shown.
  const anyMoment = left === relativeTime(new Date(now).toISOString(), now);
  const input = pause.mode === "input";
  function send() {
    if (!input) return onDecide(true);
    const r = buildAnswer(fields, values);
    if ("missing" in r) return setProblem(t("toolPause.needsValue", { field: r.missing }));
    setProblem(undefined);
    onDecide(true, r.answer);
  }
  return (
    <div
      role="group"
      aria-label={input ? t("toolPause.question") : t("toolPause.approval")}
      className="space-y-3 rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ShieldWarningIcon className="text-warn" aria-hidden="true" />
        {asker && <BotIdentity bot={asker as Bot} size={24} className="w-auto flex-none" />}
        {mail ? (
          <span>{t("toolPause.mail")}</span>
        ) : phone ? (
          <span>{t("toolPause.call")}</span>
        ) : (
          <>
            <span>{input ? t("toolPause.needsAnswer") : t("toolPause.asksToRun")}</span>
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{pause.tool}</code>
          </>
        )}
      </div>
      <ActionKindLines kinds={kinds} />
      {pause.message && (
        <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
          {pause.message}
        </p>
      )}
      {mail && (
        <div className="space-y-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">{t("toolPause.from")}</dt>
            <dd className="min-w-0 break-words">{mail.from}</dd>
            <dt className="text-muted-foreground">{t("toolPause.to")}</dt>
            <dd className="min-w-0 break-words">{mail.to.join(", ")}</dd>
            <dt className="text-muted-foreground">{t("toolPause.subject")}</dt>
            <dd className="min-w-0 break-words">{mail.subject}</dd>
          </dl>
          <pre
            tabIndex={0}
            aria-label={t("toolPause.mailText")}
            className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/60 p-2 font-sans text-sm"
          >
            {mail.text}
          </pre>
        </div>
      )}
      {phone && (
        <div className="space-y-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">{t("toolPause.number")}</dt>
            <dd className="min-w-0 break-words font-medium">{formatPhone(phone.to)}</dd>
            <dt className="text-muted-foreground">{t("toolPause.country")}</dt>
            <dd className="min-w-0 break-words">{countryName(phone.country)}</dd>
            <dt className="text-muted-foreground">{t("toolPause.longest")}</dt>
            <dd className="min-w-0">{t("toolPause.minutes", { count: phone.maxMinutes })}</dd>
            {phone.costPerMinute && (
              <>
                <dt className="text-muted-foreground">{t("toolPause.cost")}</dt>
                <dd className="min-w-0">
                  {t("toolPause.perMinute", { cost: phone.costPerMinute })}
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">{t("toolPause.machine")}</dt>
            <dd className="min-w-0">
              {phone.voicemail === "leave_message"
                ? t("toolPause.leaveMessage")
                : t("toolPause.hangUp")}
            </dd>
          </dl>
          <pre
            tabIndex={0}
            aria-label={t("toolPause.briefing")}
            className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/60 p-2 font-sans text-sm"
          >
            {phone.briefing}
          </pre>
          <p className="text-xs text-muted-foreground">{t("toolPause.callNotice")}</p>
        </div>
      )}
      {!mail && !phone && !input && pause.input && (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/60 p-2 text-xs">
          {pause.input}
        </pre>
      )}
      {input && (
        <div className="space-y-2">
          {fields.map((f) =>
            f.type === "boolean" ? (
              <label key={f.key} className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={values[f.key] === true}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.checked }))}
                />
                {f.label}
              </label>
            ) : (
              <Input
                key={f.key}
                title={f.required ? f.label : t("toolPause.optional", { field: f.label })}
                type={f.type === "number" ? "number" : "text"}
                maxLength={4000}
                value={typeof values[f.key] === "string" ? (values[f.key] as string) : ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            ),
          )}
        </div>
      )}
      {left && (
        <p className="text-xs text-muted-foreground">
          {anyMoment ? t("proposal.expiresNow") : t("proposal.expires", { when: left })}
        </p>
      )}
      {(problem || error) && (
        <p role="alert" className="text-xs text-destructive">
          {problem ?? error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="destructive" disabled={busy} onClick={() => onDecide(false)}>
          {t("toolPause.decline")}
        </Button>
        <Button size="sm" variant="success" disabled={busy} onClick={send}>
          {input ? t("askCard.send") : t("toolPause.approve")}
        </Button>
      </div>
    </div>
  );
}

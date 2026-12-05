import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { AdvancedSection } from "@/components/advanced-section";
import { EditorField } from "@/components/editor/editor";
import { Button, Input } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";

import { call } from "../chat/chat-client";
import { Badge } from "../shared/ui";
import { LayaSwitch } from "./laya-switch";
import { DECISIONS_STATUS, decisionsQueries } from "./studio-queries";
import { formText } from "../shared/form-data";

const STATUS_KEY = {
  ready: "studio:decisions.status.ready",
  loading: "studio:decisions.status.loading",
  off: "studio:decisions.status.off",
  unavailable: "studio:decisions.status.unavailable",
  checking: "studio:decisions.status.checking",
} as const;
/** A state this page does not know reads as the server sent it. */
const isKnownStatus = (status: string): status is keyof typeof STATUS_KEY =>
  Object.hasOwn(STATUS_KEY, status);

export function Decisions({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio"]);
  const qc = useQueryClient();
  const [result, setResult] = useState<{ choice: string; probabilities: Record<string, number> }>();
  const [busy, setBusy] = useState(false);
  // The model only loads once: polling stops when it is ready or off. Hidden tabs do not poll.
  const state = useQuery({
    ...decisionsQueries.status(),
    refetchInterval: (q) => {
      const s = q.state.data?.state;
      return s === "ready" || s === "off" ? false : 4000;
    },
  });
  const status = state.isError ? "unavailable" : (state.data?.state ?? "checking");
  const variant = state.data?.variant;
  async function decide(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const options = formText(f, "options")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean);
    setBusy(true);
    setResult(undefined);
    try {
      const r = await call<{
        answers: { pick: { choice: string; probabilities: Record<string, number> } };
      }>("/api/decisions", "POST", {
        subject: formText(f, "subject"),
        questions: {
          pick: {
            type: "choice",
            instructions: formText(f, "question"),
            criteria: Object.fromEntries(options.map((o) => [o, o])),
          },
        },
      });
      setResult(r.answers.pick);
    } catch {
      onError(t("decisions.notReady"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label={t("decisions.region")} className="grid items-start gap-4 xl:grid-cols-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-pretty text-muted-foreground xl:col-span-2">
        {variant
          ? t(variant === "multilingual" ? "decisions.multilingual" : "decisions.english")
          : // Not translated: the model's name.
            "Laya"}
        <Badge tone={status === "ready" ? "success" : status === "loading" ? "warning" : "neutral"}>
          {isKnownStatus(status) ? t(STATUS_KEY[status]) : status}
        </Badge>
        {t("decisions.intro")}
      </p>
      <LayaSwitch
        className="xl:col-span-2"
        onError={onError}
        // Reset, not invalidate: the badge shows "checking" until the new state arrives.
        onChanged={() => void qc.resetQueries({ queryKey: DECISIONS_STATUS })}
      />
      <AdvancedSection title={t("decisions.sample")} defaultOpen={false} className="xl:col-span-2">
        <form onSubmit={(e) => void decide(e)} className="space-y-3">
          {/* Plain on purpose: pasted external text (a ticket, an email), where `@` appears in addresses and handles. */}
          <EditorField
            title={t("decisions.situation")}
            name="subject"
            required
            rows={3}
            placeholder={t("decisions.situationPlaceholder")}
          />
          <Input
            title={t("decisions.question")}
            name="question"
            required
            placeholder={t("decisions.questionPlaceholder")}
          />
          <Input
            title={t("decisions.options")}
            name="options"
            required
            placeholder={t("decisions.optionsPlaceholder")}
          />
          <Button type="submit" size="sm" disabled={busy || status !== "ready"}>
            {busy ? t("decisions.deciding") : t("decisions.decide")}
          </Button>
        </form>
      </AdvancedSection>
      {result && (
        <div
          role="status"
          className="space-y-3 rounded-xl border bg-card p-5 text-sm xl:col-span-2"
        >
          <p className="text-base font-semibold">
            {t("decisions.result", { choice: result.choice })}
          </p>
          <ul className="space-y-2">
            {Object.entries(result.probabilities)
              .sort((a, b) => b[1] - a[1])
              .map(([k, v]) => (
                <li key={k}>
                  <div className="flex justify-between gap-3">
                    <span className="break-words">{k}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {new Intl.NumberFormat(intlLocale(), {
                        style: "percent",
                        minimumFractionDigits: 1,
                        maximumFractionDigits: 1,
                      }).format(v)}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full ${k === result.choice ? "bg-primary" : "bg-muted-foreground/40"}`}
                      style={{ width: `${v * 100}%` }}
                    />
                  </div>
                </li>
              ))}
          </ul>
        </div>
      )}
    </section>
  );
}

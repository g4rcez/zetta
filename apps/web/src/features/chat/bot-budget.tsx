import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { Button, Input, Progress, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { ApiError, call, errorMessage, type Bot } from "./chat-client";
import { Loading } from "../shared/ui";

export type BudgetOnLimit = "pause" | "warn";
export type BotBudgetView = {
  botId: string;
  period: string;
  /** Null: no budget. */
  monthlyLimitUsd: number | null;
  warnAtPercent: number;
  onLimit: BudgetOnLimit;
  spentUsd: number;
  /** Whether the bot's engine reports a cost: when not, nothing is counted and nothing is stopped. */
  counted: boolean;
};

export const budgetKey = (botId: string) => ["bot-budget", botId] as const;
const load = (botId: string) => async () =>
  (await call<{ budget: BotBudgetView }>(`/api/bots/${botId}/budget`)).budget;

/** Dollars as a person reads them: `$12.50`, and `$0.0031` for what is under a cent. */
export function usd(n: number) {
  const digits = n > 0 && n < 0.01 ? 4 : 2;
  return `$${n.toFixed(digits)}`;
}

/** How much of the budget is spent, as a whole percent, never past 100 for the bar. */
export const spentPercent = (spent: number, limit: number | null) =>
  limit ? Math.min(100, Math.round((spent / limit) * 100)) : 0;

/** The bar's color: calm until the warning, then warning, then danger once it is spent. */
export function budgetTone(
  spent: number,
  limit: number,
  warnAt: number,
): "primary" | "warn" | "danger" {
  if (spent >= limit) return "danger";
  return spent * 100 >= limit * warnAt ? "warn" : "primary";
}

/** The budget of a bot: what it may spend a month, how far it is, and what happens at the limit. */
export function BotBudget({ bot, notify }: { bot: Bot; notify: (m: string) => void }) {
  const { t } = useTranslation(["chat"]);
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: budgetKey(bot.id),
    queryFn: load(bot.id),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [limit, setLimit] = useState<string>();
  const [warn, setWarn] = useState<string>();
  const [onLimit, setOnLimit] = useState<BudgetOnLimit>();

  if (error)
    return (
      <Alert theme="danger">
        {error instanceof ApiError && error.code === "NOT_FOUND"
          ? t("budget.adminOnly")
          : t("budget.loadError")}
      </Alert>
    );
  if (!data) return <Loading />;

  const shownLimit = limit ?? (data.monthlyLimitUsd === null ? "" : String(data.monthlyLimitUsd));
  const shownWarn = warn ?? String(data.warnAtPercent);
  const shownOnLimit = onLimit ?? data.onLimit;
  const percent = spentPercent(data.spentUsd, data.monthlyLimitUsd);
  const paused =
    data.monthlyLimitUsd !== null &&
    data.onLimit === "pause" &&
    data.spentUsd >= data.monthlyLimitUsd;

  const refresh = () => qc.invalidateQueries({ queryKey: budgetKey(bot.id) });
  const reset = () => {
    setLimit(undefined);
    setWarn(undefined);
    setOnLimit(undefined);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(shownLimit);
    if (!Number.isFinite(n) || n <= 0) return setProblem(t("budget.error"));
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`/api/bots/${bot.id}/budget`, "PUT", {
        monthlyLimitUsd: n,
        warnAtPercent: Number(shownWarn),
        onLimit: shownOnLimit,
      });
      await refresh();
      reset();
      notify(t("budget.saved"));
    } catch (failure) {
      setProblem(failure instanceof ApiError ? errorMessage(failure) : t("budget.error"));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await call(`/api/bots/${bot.id}/budget`, "DELETE");
      await refresh();
      reset();
      notify(t("budget.removed"));
    } catch {
      setProblem(t("budget.error"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {paused && <Alert theme="warn">{t("budget.paused")}</Alert>}
      {data.monthlyLimitUsd !== null ? (
        <div className="space-y-1.5">
          <Progress
            value={percent}
            label={t("budget.barLabel")}
            tone={budgetTone(data.spentUsd, data.monthlyLimitUsd, data.warnAtPercent)}
          />
          <p className="text-sm text-muted-foreground">
            {t("budget.spent", {
              spent: usd(data.spentUsd),
              limit: usd(data.monthlyLimitUsd),
              period: data.period,
            })}
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("budget.none")}
          {data.spentUsd > 0 &&
            ` ${t("budget.spentOnly", { spent: usd(data.spentUsd), period: data.period })}`}
        </p>
      )}
      <form className="grid gap-3 sm:grid-cols-3" onSubmit={(e) => void save(e)}>
        <Input
          title={t("budget.limit")}
          name="monthlyLimitUsd"
          type="number"
          min={0.01}
          step="any"
          value={shownLimit}
          onChange={(e) => setLimit(e.target.value)}
        />
        <Input
          title={t("budget.warnAt")}
          name="warnAtPercent"
          type="number"
          min={1}
          max={100}
          value={shownWarn}
          onChange={(e) => setWarn(e.target.value)}
        />
        <Select
          title={t("budget.onLimit")}
          required={false}
          value={shownOnLimit}
          onChange={(e) => setOnLimit(e.target.value === "warn" ? "warn" : "pause")}
          options={[
            { value: "pause", label: t("budget.pause") },
            { value: "warn", label: t("budget.warn") },
          ]}
        />
        <div className="flex flex-wrap gap-2 sm:col-span-3">
          <Button type="submit" disabled={busy || !shownLimit}>
            {busy ? t("budget.saving") : t("budget.save")}
          </Button>
          {data.monthlyLimitUsd !== null && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove()}>
              {t("budget.remove")}
            </Button>
          )}
        </div>
      </form>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
        {!data.counted && <li>{t("budget.notCounted")}</li>}
        <li>{t("budget.subscription")}</li>
        {data.counted && <li>{t("budget.inRun")}</li>}
      </ul>
    </div>
  );
}

import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type AccountLimits,
  type LimitState,
  type LimitWindow,
  type LimitWindowId,
  accountVendor,
  limitTone,
} from "@zetta/core/account-limits";
import { ACCOUNT_ENGINE_LABELS } from "@zetta/core/engine-accounts";
import { useState } from "react";

import { EngineLogo } from "@/components/engine-logo";
import { Button, Progress } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { Badge, Empty, Loading, list, listItem } from "../shared/ui";
import { useLoadError } from "../studio/studio-queries";
import {
  engineAccountsApi,
  engineAccountsQueries,
  type AccountWithLimits,
  type UncoveredEngine,
} from "./engine-accounts-api";

const WINDOW_KEY = {
  five_hour: "engineAccounts:limits.window.five_hour",
  weekly: "engineAccounts:limits.window.weekly",
  weekly_opus: "engineAccounts:limits.window.weekly_opus",
  weekly_sonnet: "engineAccounts:limits.window.weekly_sonnet",
  monthly_premium: "engineAccounts:limits.window.monthly_premium",
} as const satisfies Record<LimitWindowId, string>;

/** Every state but `ok`, which shows the windows instead. */
const STATE_KEY = {
  per_use: "engineAccounts:limits.state.per_use",
  unsupported: "engineAccounts:limits.state.unsupported",
  signed_out: "engineAccounts:limits.state.signed_out",
  expired: "engineAccounts:limits.state.expired",
  refused: "engineAccounts:limits.state.refused",
  unreachable: "engineAccounts:limits.state.unreachable",
} as const satisfies Record<Exclude<LimitState, "ok">, string>;

/** The state of an account that the person can fix by signing in again. */
const FIXED_IN_ACCOUNTS: readonly LimitState[] = ["signed_out", "expired"];

type WindowRowProps = { meter: LimitWindow; account: string; now: number };
/** One window of an account: how much of it is used, a bar, and when it starts over. */
function WindowRow({ meter, account, now }: WindowRowProps) {
  const { t } = useTranslation(["engineAccounts"]);
  const number = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 1 });
  const name = t(WINDOW_KEY[meter.id]);
  const unlimited = meter.meter === "unlimited";
  const resets = meter.resetsAt
    ? new Date(meter.resetsAt).getTime() > now
      ? t("limits.resets", { when: relativeTime(meter.resetsAt, now) })
      : t("limits.resetDue")
    : null;
  return (
    <li className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{name}</span>
        <span className="text-muted-foreground tabular-nums">
          {unlimited
            ? t("limits.unlimited")
            : t("limits.used", { percent: number.format(meter.usedPercent) })}
        </span>
      </div>
      {!unlimited && (
        <Progress
          label={`${account} · ${name}`}
          value={meter.usedPercent}
          tone={limitTone(meter.usedPercent)}
          size="small"
        />
      )}
      {(resets || meter.total !== undefined) && (
        <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
          <span>
            {meter.used !== undefined && meter.total !== undefined
              ? t("limits.counts", {
                  used: number.format(meter.used),
                  total: number.format(meter.total),
                })
              : null}
          </span>
          <span>{resets}</span>
        </div>
      )}
    </li>
  );
}

type LimitsBodyProps = { limits: AccountLimits; name: string; now: number };
/** What an account's reading came to: its windows, or the reason there are none. */
function LimitsBody({ limits, name, now }: LimitsBodyProps) {
  const { t } = useTranslation(["engineAccounts"]);
  if (limits.state === "ok")
    return (
      <ul className="space-y-3">
        {limits.windows.map((w) => (
          <WindowRow key={w.id} meter={w} account={name} now={now} />
        ))}
      </ul>
    );
  return (
    <p className="text-muted-foreground">
      {t(STATE_KEY[limits.state])}{" "}
      {FIXED_IN_ACCOUNTS.includes(limits.state) && (
        <Link
          to="/studio/$tab"
          params={{ tab: "accounts" }}
          className="text-primary underline-offset-2 hover:underline"
        >
          {t("limits.openAccounts")}
        </Link>
      )}
    </p>
  );
}

type AccountCardProps = { item: AccountWithLimits; now: number };
/** One connected account: whose it is, then what it may still use. */
function AccountCard({ item: { account, limits, restingUntil }, now }: AccountCardProps) {
  const { t } = useTranslation(["engineAccounts"]);
  const workspace = account.use === "workspace" || account.use === "workspace_extra";
  return (
    <li className={`${listItem} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <EngineLogo harness={account.engine} size={20} />
          <div className="min-w-0">
            <p className="truncate font-medium">{account.label}</p>
            <p className="truncate text-xs text-muted-foreground">
              {accountVendor(account)}
              {limits.plan ? ` · ${limits.plan}` : ""} · {ACCOUNT_ENGINE_LABELS[account.engine]}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {restingUntil && Date.parse(restingUntil) > now && (
            <Badge tone="warning">
              {t("limits.resting", { when: relativeTime(restingUntil, now) })}
            </Badge>
          )}
          {workspace && <Badge tone="neutral">{t("limits.workspace")}</Badge>}
        </div>
      </div>
      <LimitsBody limits={limits} name={account.label} now={now} />
      <p className="text-xs text-muted-foreground">
        {t("limits.checked", { when: relativeTime(limits.checkedAt, now) })}
      </p>
    </li>
  );
}

const UNCOVERED_KEY = {
  server_login: "engineAccounts:limits.uncovered.server_login",
  no_account: "engineAccounts:limits.uncovered.no_account",
} as const satisfies Record<UncoveredEngine["reason"], string>;

type UncoveredCardProps = { item: UncoveredEngine };
/** An engine whose bots run on no account Zetta can read: said out loud, with the way to connect one. */
function UncoveredCard({ item }: UncoveredCardProps) {
  const { t } = useTranslation(["engineAccounts"]);
  const engine = ACCOUNT_ENGINE_LABELS[item.engine];
  return (
    <li className={`${listItem} space-y-2`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <EngineLogo harness={item.engine} size={20} />
          <div className="min-w-0">
            <p className="truncate font-medium">{engine}</p>
            <p className="truncate text-xs text-muted-foreground">{item.bots.join(", ")}</p>
          </div>
        </div>
        <Badge tone="warning">{t("limits.uncovered.badge")}</Badge>
      </div>
      <p className="text-muted-foreground">
        {t(UNCOVERED_KEY[item.reason], { count: item.bots.length })}{" "}
        <Link
          to="/studio/$tab"
          params={{ tab: "accounts" }}
          search={{ engine: item.engine }}
          className="text-primary underline-offset-2 hover:underline"
        >
          {t("limits.uncovered.connect", { engine })}
        </Link>
      </p>
    </li>
  );
}

type Checking = "idle" | "checking";
/** The limits of every connected account: Claude's windows, ChatGPT's, Copilot's month, one card each. */
export function AccountLimitsView({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation(["engineAccounts"]);
  const query = useQuery(engineAccountsQueries.limits());
  const [checking, setChecking] = useState<Checking>("idle");
  useLoadError(query.error, onError);
  const items = query.data?.items;
  const uncovered = query.data?.uncovered ?? [];
  const check = () => {
    setChecking("checking");
    return engineAccountsApi
      .refreshLimits()
      .catch((e) => void toast.error(errorMessage(e)))
      .finally(() => setChecking("idle"));
  };
  if (!items) return <Loading />;
  return (
    <section aria-label={t("limits.refresh")} className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm text-pretty text-muted-foreground">{t("limits.note")}</p>
        <Button size="sm" variant="outline" disabled={checking === "checking"} onClick={check}>
          <ArrowsClockwiseIcon aria-hidden="true" className="size-4" />
          {checking === "checking" ? t("limits.refreshing") : t("limits.refresh")}
        </Button>
      </div>
      {items.length === 0 && uncovered.length === 0 ? (
        <Empty>
          {t("limits.empty")}{" "}
          <Link
            to="/studio/$tab"
            params={{ tab: "accounts" }}
            className="text-primary underline-offset-2 hover:underline"
          >
            {t("limits.connect")}
          </Link>
        </Empty>
      ) : (
        <ul className={list}>
          {items.map((item) => (
            <AccountCard key={item.account.id} item={item} now={Date.now()} />
          ))}
          {uncovered.map((item) => (
            <UncoveredCard key={`${item.engine}:${item.reason}`} item={item} />
          ))}
        </ul>
      )}
    </section>
  );
}

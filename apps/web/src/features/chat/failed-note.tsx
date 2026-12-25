import { Link } from "@tanstack/react-router";
import { isAccountEngine } from "@zetta/core/engine-accounts";

import { Button } from "@/components/ui";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { useTranslation } from "@/i18n";

import { useBotStatus } from "../bots/status";
import { engineName } from "../engine-accounts/engine-choices";
import { askToSignIn } from "../engine-accounts/sign-in-prompt";
import type { MessageMeta } from "./chat-client";

/** The window names the limits page already uses. */
const WINDOW_KEY = {
  five_hour: "engineAccounts:limits.window.five_hour",
  weekly: "engineAccounts:limits.window.weekly",
  weekly_opus: "engineAccounts:limits.window.weekly_opus",
  weekly_sonnet: "engineAccounts:limits.window.weekly_sonnet",
  monthly_premium: "engineAccounts:limits.window.monthly_premium",
} as const;
const isWindow = (id: string | undefined): id is keyof typeof WINDOW_KEY =>
  id !== undefined && Object.hasOwn(WINDOW_KEY, id);

const WHY_KEY = {
  not_installed: "chat:message.failedWhy.not_installed",
  auth_required: "chat:message.failedWhy.auth_required",
  account_needs_container: "chat:message.failedWhy.account_needs_container",
  timeout: "chat:message.failedWhy.timeout",
  failed: "chat:message.failedWhy.failed",
  busy: "chat:message.failedWhy.busy",
  no_safe_mode: "chat:message.failedWhy.no_safe_mode",
  computer_unavailable: "chat:message.failedWhy.computer_unavailable",
  host_refused: "chat:message.failedWhy.host_refused",
  workspace_quota: "chat:message.failedWhy.workspace_quota",
  budget_exceeded: "chat:message.failedWhy.budget_exceeded",
} as const;
const isWhy = (error: string | undefined): error is keyof typeof WHY_KEY =>
  error !== undefined && Object.hasOwn(WHY_KEY, error);

/** The reply's text is the server's sentence about the failure, and the note under it says the same in the person's language. */
export const noteSaysItAll = (meta: MessageMeta | null | undefined) =>
  meta?.body === "notice" && (meta.error === "quota" || isWhy(meta.error));

const LINK = "w-fit text-xs text-primary hover:underline";

/** The way out of a sign-in failure: the bot's own sign-in while it is disconnected, else the engine's accounts. */
function SignInAction({ botId, engine }: { botId: string; engine: string }) {
  const { t } = useTranslation(["chat"]);
  if (useBotStatus(botId)?.signIn)
    return (
      <Button type="button" size="sm" className="w-fit" onClick={() => askToSignIn(botId)}>
        {t("message.connectEngine", { engine: engineName(engine) })}
      </Button>
    );
  return (
    <Link to="/studio/$tab" params={{ tab: "accounts" }} search={{ engine }} className={LINK}>
      {t("message.checkAccount")}
    </Link>
  );
}

/**
 * What sits under a reply that failed: `[CODE]` and what went wrong, what the engine said, and the way out. The code is the engine's own;
 * a failure Zetta found before the engine ran has Zetta's.
 */
export function FailedNote({
  meta,
  botId,
}: {
  meta: MessageMeta | null | undefined;
  botId?: string | null | undefined;
}) {
  const { t } = useTranslation(["chat", "engineAccounts"]);
  const format = useTimeFormat();
  const code = meta?.reason?.code ?? meta?.error?.toUpperCase();
  const engine = meta?.engine;
  const limit = meta?.limit;
  const window = isWindow(limit?.window) ? t(WINDOW_KEY[limit.window]) : undefined;
  const when = limit?.resetsAt
    ? formatDateTime(limit.resetsAt, format, { dateStyle: "short", timeStyle: "short" })
    : undefined;
  // Whole sentences, one per case: the words around the window and the time differ by language.
  const limitLine = window
    ? when
      ? t("message.limitWindowResets", { window, when })
      : t("message.limitWindow", { window })
    : when
      ? t("message.limitResets", { when })
      : t("message.limit");
  const line =
    meta?.error === "quota"
      ? limitLine
      : noteSaysItAll(meta) && isWhy(meta?.error)
        ? t(WHY_KEY[meta.error], { engine: engine ? engineName(engine) : "" })
        : t("message.failed");
  return (
    <>
      <p role="alert" className="text-xs font-medium text-destructive">
        {code && <span className="font-mono">{`[${code}] `}</span>}
        {line}
      </p>
      {meta?.reason?.text && (
        <p className="font-mono text-xs break-words text-muted-foreground">{meta.reason.text}</p>
      )}
      {meta?.error === "quota" && (
        <Link to="/ai-limits" className={LINK}>
          {t("message.seeLimits")}
        </Link>
      )}
      {meta?.error === "not_installed" && engine && (
        <Link to="/studio/$tab" params={{ tab: "accounts" }} search={{ engine }} className={LINK}>
          {t("message.setUpEngine")}
        </Link>
      )}
      {meta?.error === "auth_required" && botId && isAccountEngine(engine) && (
        <SignInAction botId={botId} engine={engine} />
      )}
    </>
  );
}

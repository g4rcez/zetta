import { Link } from "@tanstack/react-router";

import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { useTranslation } from "@/i18n";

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

/** What sits under a reply that failed: a usage limit says which one and when it starts over; anything else keeps the plain line. */
export function FailedNote({ meta }: { meta: MessageMeta | undefined }) {
  const { t } = useTranslation(["chat", "engineAccounts"]);
  const format = useTimeFormat();
  if (meta?.error !== "quota")
    return (
      <>
        <p role="alert" className="text-xs font-medium text-destructive">
          {t("message.failed")}
        </p>
        {meta?.error === "not_installed" && meta.engine && (
          <Link
            to="/studio/$tab"
            params={{ tab: "accounts" }}
            search={{ engine: meta.engine }}
            className="w-fit text-xs text-primary hover:underline"
          >
            {t("message.setUpEngine")}
          </Link>
        )}
      </>
    );
  const limit = meta.limit;
  const window = isWindow(limit?.window) ? t(WINDOW_KEY[limit.window]) : undefined;
  const when = limit?.resetsAt
    ? formatDateTime(limit.resetsAt, format, { dateStyle: "short", timeStyle: "short" })
    : undefined;
  // Whole sentences, one per case: the words around the window and the time differ by language.
  const line = window
    ? when
      ? t("message.limitWindowResets", { window, when })
      : t("message.limitWindow", { window })
    : when
      ? t("message.limitResets", { when })
      : t("message.limit");
  return (
    <>
      <p role="alert" className="text-xs font-medium text-destructive">
        {line}
      </p>
      <Link to="/ai-limits" className="w-fit text-xs text-primary hover:underline">
        {t("message.seeLimits")}
      </Link>
    </>
  );
}

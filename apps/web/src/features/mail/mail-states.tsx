import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { mailQueries, type Failure } from "./mail-api";

/** One quiet state: a sentence that says what is going on and one action. No illustration. */
export function StateBox({
  title,
  children,
  action,
  role = "status",
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <div role={role} className="flex flex-col items-start gap-3 p-6 text-sm">
      <h2 className="text-base font-medium text-balance">{title}</h2>
      {children && <div className="max-w-prose text-pretty text-muted-foreground">{children}</div>}
      {action}
    </div>
  );
}

export function ConnectLink() {
  const { t } = useTranslation(["mail"]);
  return (
    <Link
      to="/mail/new"
      className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {t("connectMailbox")}
    </Link>
  );
}

export function NoMailbox() {
  const { t } = useTranslation(["mail"]);
  return (
    <StateBox title={t("states.none")} action={<ConnectLink />}>
      {t("states.noneBody")}
    </StateBox>
  );
}

/** What was being read. The ids are data; the sentence for each is in the locale files. */
const COULD_NOT_READ = {
  "the inbox": "mail:states.couldNotRead.inbox",
  "this conversation": "mail:states.couldNotRead.conversation",
  "your mailboxes": "mail:states.couldNotRead.mailboxes",
} as const;

/** Why a read failed, in plain words, with the one thing to do about it. */
export function ReadFailure({
  failure,
  mailboxId,
  onRetry,
  what,
}: {
  failure: Failure;
  mailboxId: string;
  onRetry: () => void;
  what: keyof typeof COULD_NOT_READ;
}) {
  const { t } = useTranslation(["mail", "common"]);
  // The mailbox list is already loaded by every page that shows a read failure; it tells which kind of mailbox this is.
  const kind = useQuery(mailQueries.mailboxes()).data?.find((m) => m.id === mailboxId)?.kind;
  if (failure.kind === "needs_auth" && (kind === "google" || kind === "microsoft")) {
    const name = kind === "google" ? "Google" : "Microsoft";
    return (
      <StateBox
        title={t("states.signInAgain", { provider: name })}
        role="alert"
        action={
          <Link
            to="/plugins/$pluginId"
            params={{ pluginId: kind }}
            className="inline-flex h-8 items-center rounded-md border border-field px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {t("openPlugin", { provider: name })}
          </Link>
        }
      >
        {t("states.signInAgainBody", { provider: name })} {failure.message}
      </StateBox>
    );
  }
  if (failure.kind === "needs_auth")
    return (
      <StateBox
        title={t("states.refused")}
        role="alert"
        action={
          <Link
            to="/mail/$mailboxId/settings"
            params={{ mailboxId }}
            className="inline-flex h-8 items-center rounded-md border border-field px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {t("states.changePassword")}
          </Link>
        }
      >
        {t("states.refusedBody")}
      </StateBox>
    );
  if (failure.kind === "not_found")
    return <StateBox title={t("states.gone")}>{t("states.goneBody")}</StateBox>;
  return (
    <StateBox
      role="alert"
      title={failure.kind === "rate_limited" ? t("states.tooMany") : t(COULD_NOT_READ[what])}
      action={
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          {t("common:retry")}
        </Button>
      }
    >
      {failure.message}
    </StateBox>
  );
}

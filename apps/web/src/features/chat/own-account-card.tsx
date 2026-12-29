import { Alert } from "@g4rcez/components/alert";
import { UserCircleIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";

import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import type { Bot } from "./chat-client";

/** What the card of a held call carries when the call would use the person's own account: the names of the apps. */
export type OwnAccountPatch = { ownAccount?: { plugins?: unknown } };

export const ownAccountApps = (patch: unknown): string[] | undefined => {
  const apps = (patch as OwnAccountPatch | undefined)?.ownAccount?.plugins;
  return Array.isArray(apps) ? apps.filter((a): a is string => typeof a === "string") : undefined;
};

/**
 * A bot someone else owns wants to use the person's own account at an app, and the person has not said it may. Four answers: this once,
 * always for this bot, always for every bot shared with them, or not at all. Nothing runs before one of the first three.
 */
export function OwnAccountCard({
  asker,
  apps,
  busy,
  error,
  onDecide,
}: {
  asker?: Pick<Bot, "id" | "name"> | undefined;
  apps: string[];
  busy: boolean;
  error?: string | undefined;
  /** `remember` keeps the answer for this bot, or for every bot someone else owns. */
  onDecide: (approve: boolean, remember?: "bot" | "all") => void;
}) {
  const { t } = useTranslation(["chat"]);
  return (
    <div
      role="group"
      aria-label={t("proposal.ownAccount.title")}
      className="space-y-3 rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <UserCircleIcon className="text-warn" aria-hidden="true" />
        {asker && <BotIdentity bot={asker as Bot} size={24} className="w-auto flex-none" />}
        <span>{t("proposal.ownAccount.asks")}</span>
      </div>
      <p className="text-pretty text-muted-foreground">
        {t("proposal.ownAccount.body", { apps: apps.join(", ") })}
      </p>
      {error && <Alert theme="danger">{error}</Alert>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => onDecide(false)}
        >
          {t("proposal.ownAccount.skip")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onDecide(true, "all")}
        >
          {t("proposal.ownAccount.all")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onDecide(true, "bot")}
        >
          {t("proposal.ownAccount.bot")}
        </Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => onDecide(true)}>
          {t("proposal.ownAccount.once")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey="proposal.ownAccount.forget"
          components={{
            prefs: <Link to="/preferences" hash="approvals" className="underline" />,
          }}
        />
      </p>
    </div>
  );
}

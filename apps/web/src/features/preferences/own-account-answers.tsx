import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage, type Bot } from "../chat/chat-client";
import { accountUseApi, accountUseQueries, type AccountConsent } from "../plugins/account-use-api";

/**
 * The bots other people own that this person let use their own accounts at apps without asking each time. Forgetting an answer makes
 * the bot ask again on its next use.
 */
export function OwnAccountAnswers() {
  const { t } = useTranslation(["preferences"]);
  const qc = useQueryClient();
  const options = accountUseQueries.consents();
  const list = useQuery(options);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  async function forget(answer: AccountConsent) {
    setBusy(answer.id);
    setError(undefined);
    try {
      await accountUseApi.forget(answer.id);
      qc.setQueryData<AccountConsent[]>(options.queryKey, (old) =>
        old?.filter((x) => x.id !== answer.id),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  const shown = error ?? (list.error ? errorMessage(list.error) : undefined);
  const answers = list.data ?? [];
  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{t("approvals.ownAccount.title")}</h3>
        <p className="text-xs text-muted-foreground">{t("approvals.ownAccount.description")}</p>
      </div>
      {shown && <Alert theme="danger">{shown}</Alert>}
      {list.data && !answers.length && (
        <p className="text-sm text-muted-foreground">{t("approvals.ownAccount.none")}</p>
      )}
      {answers.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border">
          {answers.map((a) => {
            const name =
              a.reach === "all"
                ? t("approvals.ownAccount.all")
                : (a.botName ?? t("approvals.ownAccount.deleted"));
            return (
              <li key={a.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                {a.reach === "bot" && a.botId && a.botName ? (
                  <BotIdentity
                    bot={{ id: a.botId, name: a.botName } as Bot}
                    size={20}
                    className="w-auto min-w-0"
                  />
                ) : (
                  <span className="min-w-0 truncate">{name}</span>
                )}
                {/* No hint: the button shows its text; the label only adds which answer it forgets. */}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy === a.id}
                  aria-label={t("approvals.ownAccount.forgetFor", { name })}
                  onClick={() => void forget(a)}
                >
                  {t("approvals.ownAccount.forget")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

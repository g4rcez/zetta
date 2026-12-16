import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { Choice } from "../shared/ui";
import {
  accountUseApi,
  accountUseQueries,
  type AccountUse,
  type BotAccountUse as Row,
} from "./account-use-api";

/** The order a person reads them in: the choice that lends nothing first. */
const ORDER = ["each_person", "owner", "team"] as const satisfies readonly AccountUse[];

const CHOICE_KEY = {
  each_person: "accountUse.choice.eachPerson",
  owner: "accountUse.choice.owner",
  team: "accountUse.choice.team",
} as const satisfies Record<AccountUse, string>;
const HINT_KEY = {
  each_person: "accountUse.choice.eachPersonHint",
  owner: "accountUse.choice.ownerHint",
  team: "accountUse.choice.teamHint",
} as const satisfies Record<AccountUse, string>;
/** What a person who cannot change it reads. */
export const ACCOUNT_USE_LINE_KEY = {
  each_person: "accountUse.line.eachPerson",
  owner: "accountUse.line.owner",
  team: "accountUse.line.team",
} as const satisfies Record<AccountUse, string>;

function AccountUseRow({
  row,
  busy,
  onPick,
}: {
  row: Row;
  busy: boolean;
  onPick: (use: AccountUse) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  if (!row.editable)
    return (
      <li className="rounded-lg border bg-card p-3 text-sm">
        <span className="font-medium">{row.name}</span>
        <p className="text-xs text-muted-foreground">
          {t(ACCOUNT_USE_LINE_KEY[row.use], { name: row.name })}
        </p>
      </li>
    );
  return (
    <li className="space-y-2 rounded-lg border bg-card p-3">
      <span className="text-sm font-medium">{row.name}</span>
      <div
        role="radiogroup"
        aria-label={t("accountUse.group", { name: row.name })}
        className="grid gap-3 sm:grid-cols-3"
      >
        {ORDER.filter((use) => row.choices.includes(use)).map((use) => (
          <Choice
            key={use}
            name={`account-use-${row.id}`}
            value={use}
            checked={row.use === use}
            onSelect={() => {
              if (!busy && row.use !== use) onPick(use);
            }}
            title={t(CHOICE_KEY[use])}
          >
            {t(HINT_KEY[use], { name: row.name })}
          </Choice>
        ))}
      </div>
      {row.personal && row.use === "owner" && (
        <Alert theme="warn">{t("accountUse.personal", { name: row.name })}</Alert>
      )}
    </li>
  );
}

/**
 * Whose account each app of a bot uses when someone other than the owner talks to it. It sits under the bot's plugins, on the page that
 * creates the bot and on the one that edits it. The owner picks; anyone else the bot is shared with reads what was picked.
 */
export function BotAccountUse({ botId }: { botId: string }) {
  const { t } = useTranslation(["plugins"]);
  const qc = useQueryClient();
  const options = accountUseQueries.bot(botId);
  const list = useQuery(options);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();
  async function pick(row: Row, use: AccountUse) {
    setBusy(row.id);
    setError(undefined);
    setSaved(undefined);
    try {
      const r = await accountUseApi.set(botId, row.id, use);
      qc.setQueryData<Row[]>(options.queryKey, (old) =>
        old?.map((x) => (x.id === row.id ? { ...x, use: r.use } : x)),
      );
      setSaved(row.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  const rows = list.data ?? [];
  if (list.error) return <Alert theme="danger">{errorMessage(list.error)}</Alert>;
  if (!rows.length) return null;
  const mine = rows.some((r) => r.editable);
  return (
    <section aria-label={t("accountUse.title")} className="space-y-2">
      <div>
        <h3 className="text-sm font-medium">{t("accountUse.title")}</h3>
        <p className="text-xs text-muted-foreground">
          {mine ? t("accountUse.intro") : t("accountUse.introReader")}
        </p>
        <p className="text-xs text-muted-foreground">{t("accountUse.unattended")}</p>
      </div>
      {error && <Alert theme="danger">{error}</Alert>}
      <ul className="space-y-2">
        {rows.map((row) => (
          <AccountUseRow
            key={row.id}
            row={row}
            busy={busy === row.id}
            onPick={(use) => void pick(row, use)}
          />
        ))}
      </ul>
      <p role="status" className="text-xs text-muted-foreground">
        {saved ? t("accountUse.saved") : ""}
      </p>
    </section>
  );
}

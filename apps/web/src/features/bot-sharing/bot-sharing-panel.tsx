import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage, type Bot } from "../chat/chat-client";
import { Loading } from "../shared/ui";
import {
  botSharingApi,
  botSharingQueries,
  type BotSharing,
  type SharingVisibility,
} from "./bot-sharing-api";
import { accountUseQueries } from "../plugins/account-use-api";
import { ACCOUNT_USE_LINE_KEY } from "../plugins/bot-account-use";
import { PeoplePicker } from "./people-picker";
import { VisibilityChoice } from "./visibility-choice";

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/** For each app of a shared bot, whose account the people it is shared with use. Read here; set under the bot's plugins. */
function SharedAccounts({ botId }: { botId: string }) {
  const { t } = useTranslation(["botSharing", "plugins"]);
  const list = useQuery(accountUseQueries.bot(botId));
  if (!list.data?.length) return null;
  return (
    <section aria-label={t("botSharing:accounts.title")} className="space-y-1">
      <h4 className="text-sm font-medium">{t("botSharing:accounts.title")}</h4>
      <ul className="space-y-1 text-xs text-muted-foreground">
        {list.data.map((row) => (
          <li key={row.id}>{t(`plugins:${ACCOUNT_USE_LINE_KEY[row.use]}`, { name: row.name })}</li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{t("botSharing:accounts.change")}</p>
    </section>
  );
}

function SharingForm({
  bot,
  sharing,
  onBotChange,
  notify,
}: {
  bot: Bot;
  sharing: BotSharing;
  onBotChange: (b: Bot) => void;
  notify: (m: string) => void;
}) {
  const { t } = useTranslation(["botSharing"]);
  const queryClient = useQueryClient();
  const savedIds = sharing.people.items.map((p) => p.userId);
  const [visibility, setVisibility] = useState<SharingVisibility>(sharing.visibility);
  const [ids, setIds] = useState<string[]>(savedIds);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const people = visibility === "people";
  const changed = visibility !== sharing.visibility || (people && !sameIds(ids, savedIds));
  async function save() {
    setError(undefined);
    setSaving(true);
    try {
      const saved = await botSharingApi.set(
        bot.id,
        sharing.version,
        visibility,
        people ? ids : undefined,
      );
      onBotChange({ ...bot, visibility: saved.visibility, version: saved.version });
      await queryClient.invalidateQueries({ queryKey: ["bot-sharing"] });
      notify(t("saved"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-4">
      <VisibilityChoice value={visibility} onChange={setVisibility} />
      {people && (
        <PeoplePicker
          chosen={ids}
          onChange={setIds}
          saved={sharing.people.items}
          hideYou={bot.canEdit}
        />
      )}
      {visibility !== "private" && <SharedAccounts botId={bot.id} />}
      {!bot.canEdit && <p className="text-xs text-muted-foreground">{t("adminNote")}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
        {error ? (
          <p role="alert" className="mr-auto text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={saving || !changed || (people && ids.length === 0)}
          onClick={() => void save()}
        >
          {t("save")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Who a bot is shared with, in the bot's settings. The owner changes it, and so does an administrator for a bot that is not private
 * (`bot.canShare`); anyone else only reads what it is now.
 */
export function BotSharingPanel({
  bot,
  onBotChange,
  notify,
}: {
  bot: Bot;
  onBotChange: (b: Bot) => void;
  notify: (m: string) => void;
}) {
  const { t } = useTranslation(["botSharing"]);
  const sharing = useQuery({
    ...botSharingQueries.sharing(bot.id),
    enabled: bot.canShare === true,
  });
  if (!bot.canShare)
    return <p className="text-sm text-muted-foreground">{t(`readOnly.${bot.visibility}`)}</p>;
  if (sharing.isPending) return <Loading />;
  if (sharing.isError) return <Alert theme="danger">{errorMessage(sharing.error)}</Alert>;
  return (
    <SharingForm
      key={`${bot.id}-${sharing.data.version}`}
      bot={bot}
      sharing={sharing.data}
      onBotChange={onBotChange}
      notify={notify}
    />
  );
}

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { BotPickerPages } from "@/components/bot-picker-pages";
import { Checkbox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";

import { errorMessage, type Bot } from "../chat/chat-client";
import { useBotPicker, type BotFilters } from "../chat/use-bots";
import { discussionsApi } from "./discussions-api";

const READY: BotFilters = { setup: "ready" };

/** Which bots this bot may open a group discussion with right away (for you only). Others need your approval each time. */
export function BotPeersSection({ bot }: { bot: Bot }) {
  const { t } = useTranslation(["discussions", "common"]);
  const qc = useQueryClient();
  const key = ["bots", bot.id, "peers"];
  const query = useQuery({ queryKey: key, queryFn: () => discussionsApi.peers(bot.id) });
  const peers = useMemo(
    () => (query.data ? new Set(query.data.map((x) => x.id)) : undefined),
    [query.data],
  );
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (query.error) setStatus(errorMessage(query.error));
  }, [query.error]);
  // The ready bots a page at a time, the server searching them; every allowed one is shown, since the whole set is saved.
  const picker = useBotPicker(READY, [...(peers ?? [])]);
  const others = picker.bots.filter((b) => b.id !== bot.id && b.onboarded);
  async function toggle(id: string, on: boolean) {
    if (!peers) return;
    const next = new Set(peers);
    if (on) next.add(id);
    else next.delete(id);
    setBusy(true);
    setStatus(undefined);
    try {
      qc.setQueryData(key, await discussionsApi.setPeers(bot.id, [...next]));
      setStatus(t("peers.saved"));
    } catch (e) {
      setStatus(errorMessage(e));
    }
    setBusy(false);
  }
  return (
    <section aria-label={t("peers.title")} className="space-y-2">
      <p className="text-xs text-muted-foreground">{t("peers.intro", { name: bot.name })}</p>
      {!peers || !picker.listed ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("common:loading")}
        </p>
      ) : others.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("peers.none")}</p>
      ) : (
        <ul className="space-y-1">
          {others.map((b) => (
            <li key={b.id}>
              <Checkbox
                checked={peers.has(b.id)}
                disabled={busy}
                onChange={(e) => void toggle(b.id, e.target.checked)}
              >
                <BotIdentity
                  bot={b}
                  size={24}
                  sub={
                    b.codeAccess
                      ? t("peers.canChangeCode", { role: shownBotRole(b) })
                      : shownBotRole(b)
                  }
                />
              </Checkbox>
            </li>
          ))}
        </ul>
      )}
      <BotPickerPages picker={picker} />
      <p role="status" className="text-xs empty:hidden">
        {status}
      </p>
    </section>
  );
}

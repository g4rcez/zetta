import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Checkbox, Input } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";

import { errorMessage, type Bot } from "../chat/chat-client";
import { inboundApi, inboundQueries } from "./inbound-api";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatTime, type TimeFormat } from "@/features/preferences/time-format";

const when = (iso: string | null, f: TimeFormat) =>
  iso ? formatTime(iso, f, { hour: "numeric", minute: "2-digit" }) : t("inbound:never");

/**
 * Incoming messages: this bot answers new messages that outside people send through a channel plugin (WhatsApp, Telegram...). Each
 * chat gets its own conversation; the bot can only read, reply to that chat, hand off to you or open a room with pre-approved bots.
 */
export function BotInboundSection({ bot }: { bot: Bot }) {
  const { t } = useTranslation(["inbound", "common"]);
  const tf = useTimeFormat();
  const qc = useQueryClient();
  const list = useInfiniteQuery(inboundQueries.forBot(bot.id));
  const { error } = list;
  const options = list.data && flatItems(list.data);
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState<string>();
  useEffect(() => {
    if (error) setStatus(errorMessage(error));
  }, [error]);
  const load = () => qc.invalidateQueries({ queryKey: inboundQueries.forBot(bot.id).queryKey });
  async function run(id: string, work: () => Promise<unknown>, done: string) {
    setBusy(id);
    setStatus(undefined);
    try {
      await work();
      setStatus(done);
      await load();
    } catch (e) {
      setStatus(errorMessage(e));
    }
    setBusy(undefined);
  }
  if (!bot.canEdit) return <p className="text-xs text-muted-foreground">{t("ownerOnly")}</p>;
  return (
    <section aria-label={t("title")} className="space-y-3">
      <p className="text-xs text-muted-foreground">{t("intro", { name: bot.name })}</p>
      {!options ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("common:loading")}
        </p>
      ) : options.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("noPlugin")}</p>
      ) : (
        options.map((o) => {
          const mine = o.route?.botId === bot.id,
            on = mine && o.route!.enabled,
            filter = o.route?.filter ?? { direct: true, groups: false, chats: [] };
          return (
            <div key={o.pluginId} className="space-y-2 rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Checkbox
                  checked={on}
                  disabled={busy === o.pluginId || !o.bound}
                  onChange={(e) =>
                    void run(
                      o.pluginId,
                      () =>
                        inboundApi.set(bot.id, o.pluginId, { enabled: e.target.checked, filter }),
                      e.target.checked
                        ? t("nowAnswers", { name: bot.name, channel: o.label })
                        : t("noLongerAnswered", { channel: o.label }),
                    )
                  }
                >
                  {t("answer", { channel: o.label })}
                </Checkbox>
                {on && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === o.pluginId}
                    onClick={() =>
                      void run(o.pluginId, () => inboundApi.pollNow(o.route!.id), t("checked"))
                    }
                  >
                    {t("checkNow")}
                  </Button>
                )}
              </div>
              {!o.bound && (
                <p className="text-xs text-muted-foreground">
                  {t("connectFirst", { plugin: o.name, name: bot.name })}
                </p>
              )}
              {o.route && !mine && o.route.enabled && (
                <p className="text-xs text-warn">
                  {t("moves", { current: o.route.botName, channel: o.label, name: bot.name })}
                </p>
              )}
              {on && (
                <form
                  className="space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void run(
                      o.pluginId,
                      () =>
                        inboundApi.set(bot.id, o.pluginId, {
                          enabled: true,
                          filter: {
                            direct: f.get("direct") === "on",
                            groups: f.get("groups") === "on",
                            chats: String(f.get("chats") ?? "")
                              .split(/[\s,;]+/)
                              .filter(Boolean),
                          },
                        }),
                      t("saved"),
                    );
                  }}
                >
                  <div className="flex flex-wrap gap-4">
                    <Checkbox name="direct" defaultChecked={filter.direct}>
                      {t("direct")}
                    </Checkbox>
                    <Checkbox name="groups" defaultChecked={filter.groups}>
                      {t("groups")}
                    </Checkbox>
                  </div>
                  <Input
                    title={t("onlyChats")}
                    name="chats"
                    required={false}
                    defaultValue={filter.chats.join(", ")}
                    placeholder={t("onlyChatsPlaceholder")}
                  />
                  <Button size="sm" type="submit" disabled={busy === o.pluginId}>
                    {t("common:save")}
                  </Button>
                </form>
              )}
              {mine && (
                <p className="text-xs text-muted-foreground">
                  {t("lastChecked", { when: when(o.route!.lastPolledAt, tf) })}
                  {o.route!.lastError ? (
                    <span className="text-destructive"> · {o.route!.lastError}</span>
                  ) : null}
                </p>
              )}
              {on && (
                <p className="text-xs text-muted-foreground">
                  {t("allowSending", { name: bot.name, plugin: o.name })}
                </p>
              )}
            </div>
          );
        })
      )}
      <LoadMore
        hasMore={list.hasNextPage}
        loading={list.isFetchingNextPage}
        onMore={() => void list.fetchNextPage()}
      />
      <p role="status" className="text-xs empty:hidden">
        {status}
      </p>
    </section>
  );
}

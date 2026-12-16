import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { Trans, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { Empty } from "../shared/ui";
import { accountUseQueries } from "./account-use-api";
import { BotAccountUse } from "./bot-account-use";
import { PluginIcon } from "./plugin-icon";
import {
  pluginsApiFor,
  pluginsQueries,
  setBoundInCache,
  usePlugins,
  type PluginScope,
} from "./plugins-api";
import { ToggleCard } from "./toggle-card";
import { ToolPicker } from "./tool-picker";
import { Alert } from "@g4rcez/components/alert";

const key = (id: string, scope: PluginScope) => `${id}:${scope}`;

/**
 * Which installed plugins / MCP servers one bot may use. Bindings are per user: toggling here never affects another person's access
 * to a shared bot. A plugin set up both for you and for the team shows two rows; with both on, the bot asks which one to use. Mount inside any bot settings surface: `<BotPluginsSection botId={bot.id} />`.
 */
export function BotPluginsSection({
  botId,
  disabled = false,
}: {
  botId: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["plugins"]);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => setError(undefined), [botId]);
  const { catalog, installed } = usePlugins(setError);
  const botPlugins = useQuery(pluginsQueries.botPlugins(botId));
  const loadError = botPlugins.error;
  useEffect(() => {
    if (loadError) setError(errorMessage(loadError));
  }, [loadError]);
  const bound = useMemo(
    () => new Set((botPlugins.data ?? []).map((x) => key(x.id, x.scope))),
    [botPlugins.data],
  );
  async function toggle(id: string, scope: PluginScope, on: boolean) {
    setBusy(key(id, scope));
    setError(undefined);
    try {
      await pluginsApiFor(scope).setBound(botId, id, on);
      setBoundInCache(qc, botId, id, scope, on);
      // What can be chosen for the people the bot is shared with follows what is switched on.
      void qc.invalidateQueries({ queryKey: accountUseQueries.bot(botId).queryKey });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  const ready = installed !== undefined && catalog !== undefined && botPlugins.data !== undefined;
  const rows = (installed ?? [])
    .map((i) => ({
      i,
      scope: (i.sharing === "team" ? "team" : "mine") as PluginScope,
      meta: catalog?.find((c) => c.id === i.id),
    }))
    .filter((r) => r.meta);
  return (
    <section aria-label={t("bots.region")} className="space-y-2">
      <div>
        <h3 className="text-sm font-medium">{t("bots.title")}</h3>
        <p className="text-xs text-muted-foreground">
          <Trans
            t={t}
            i18nKey="bots.intro"
            components={{
              studio: (
                <Link
                  to="/studio/$tab"
                  params={{ tab: "plugins" }}
                  className="underline underline-offset-2"
                />
              ),
            }}
          />
        </p>
      </div>
      {error && <Alert theme="danger">{error}</Alert>}
      {!ready && !error && <Empty>{t("general.loading")}</Empty>}
      {ready && rows.length === 0 && <Empty>{t("bots.none")}</Empty>}
      <ul className="space-y-2">
        {rows.map(({ i, scope, meta }) => {
          const k = key(i.id, scope);
          const both = rows.filter((r) => r.i.id === i.id && bound.has(key(r.i.id, r.scope)));
          const name = scope === "team" ? t("bots.teamName", { name: meta!.name }) : meta!.name;
          return (
            <li key={k} className="space-y-1">
              <ToggleCard
                leading={<PluginIcon id={meta!.id} name={meta!.icon} className="size-6" />}
                title={name}
                description={meta!.description}
                {...(scope === "team"
                  ? {
                      detail: t("bots.teamDetail"),
                    }
                  : {})}
                label={t("bots.usedBy", { name })}
                checked={bound.has(k)}
                disabled={disabled || busy === k}
                onChange={(on) => void toggle(i.id, scope, on)}
              />
              {bound.has(k) && both.length > 1 && scope === "mine" && (
                <p className="text-xs text-muted-foreground">
                  {t("bots.both", { name: meta!.name })}
                </p>
              )}
              {bound.has(k) && (
                <ToolPicker botId={botId} serverId={i.serverId} name={name} disabled={disabled} />
              )}
            </li>
          );
        })}
      </ul>
      <BotAccountUse botId={botId} />
    </section>
  );
}

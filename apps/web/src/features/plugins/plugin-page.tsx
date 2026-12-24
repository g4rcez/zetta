import { ArrowLeftIcon, ArrowSquareOutIcon, UserIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import { BotAvatar } from "@/components/bot-avatar";
import { BotPickerPages } from "@/components/bot-picker-pages";
import { Button } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { errorMessage } from "../chat/chat-client";
import { useBotPicker } from "../chat/use-bots";
import { ConfirmButton, Empty, Loading, Panel } from "../shared/ui";
import { BotChoice } from "./bot-choice";
import { ChoiceBoxes } from "./choice-boxes";
import { ComposioConnect } from "./composio-connect";
import { CUSTOM_OAUTH, OAuthConnect } from "./oauth-connect";
import { GithubAuth, type GithubMethod } from "./github-auth";
import { GoogleConnect } from "./google-connect";
import { MicrosoftConnect } from "./microsoft-connect";
import { FieldInput, probeKey, StatusBadge, useProbes, type Probe } from "./plugin-parts";
import { PluginIcon } from "./plugin-icon";
import { PluginServerSection } from "./plugin-server-section";
import {
  categoryName,
  PluginScopeProvider,
  pluginsApiFor,
  pluginsQueries,
  setBoundInCache,
  usePluginApi,
  usePlugins,
  usePluginScope,
  type PluginField,
  type PluginMeta,
  type PluginScope,
} from "./plugins-api";
import { RedditConnect } from "./reddit-connect";
import { TelegramConnect, TelegramInstall } from "./telegram";
import { ToggleCard } from "./toggle-card";
import { VaultGrants } from "./vault-grants";
import { WhatsappInstall } from "./whatsapp-install";
import { WhatsappPairing } from "./whatsapp-pairing";

const settingsText = (meta: PluginMeta, scope: PluginScope) => {
  const stored =
    scope === "team"
      ? translate("plugins:page.settingsTeam")
      : translate("plugins:page.settingsMine");
  return meta.auth === "oauth" ? `${stored} ${translate("plugins:page.settingsOauth")}` : stored;
};

/** Firecrawl asks only for what the chosen place needs; no choice ("keep current") shows everything. */
function fieldsFor(meta: PluginMeta, place: string) {
  if (meta.id !== "firecrawl" || !place || place === "own") return meta.fields;
  return meta.fields.filter((f) => f.key === "mode" || (place === "cloud" && f.key === "apiKey"));
}
const placePicker = (meta: PluginMeta, field: PluginField, pick: (value: string) => void) =>
  meta.id === "firecrawl" && field.key === "mode" ? pick : undefined;

/** Generic install form: the plugin's fields and the bots that may use it. */
function InstallForm({
  meta,
  onCancel,
  onDone,
}: {
  meta: PluginMeta;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const pluginsApi = usePluginApi();
  const scope = usePluginScope();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string>();
  const [method, setMethod] = useState<GithubMethod>("cli");
  const [place, setPlace] = useState("cloud");
  const github = meta.id === "github";
  // A built-in plugin needs nothing filled in: activating it is choosing the bots. Its optional settings come after, on its page.
  const builtin = Boolean(meta.builtin);
  const verb = builtin ? t("page.activate") : t("page.install");
  const named = builtin
    ? t("page.activateName", { name: meta.name })
    : t("page.installName", { name: meta.name });
  const teamTitle = builtin
    ? t("page.activateTeam", { name: meta.name })
    : t("page.installTeam", { name: meta.name });
  // GitHub asks for a token only when the person picks the token method; the CLI method installs without one.
  const fields = builtin
    ? []
    : github
      ? method === "token"
        ? meta.fields.map((f) => ({ ...f, optional: false }))
        : []
      : fieldsFor(meta, place);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const config: Record<string, string> = {};
    if (!builtin)
      for (const field of meta.fields) config[field.key] = String(f.get(field.key) ?? "").trim();
    setBusy(true);
    setLocal(undefined);
    try {
      await pluginsApi.install(meta.id, config, [...chosen]);
      onDone();
    } catch (x) {
      setLocal(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel
      title={scope === "team" ? teamTitle : named}
      {...(scope === "team" ? { description: t("page.teamDescription") } : {})}
    >
      <form onSubmit={(e) => void submit(e)} className="space-y-3 text-sm" aria-label={named}>
        {meta.transport === "stdio" && (
          <p className="text-xs text-muted-foreground">{t("page.stdio")}</p>
        )}
        {!meta.verified && <Alert theme="warn">{meta.notes}</Alert>}
        {meta.verified && meta.notes && (
          <p className="text-xs text-muted-foreground">{meta.notes}</p>
        )}
        {github && <GithubAuth method={method} onChange={setMethod} />}
        {fields.map((f) => (
          <FieldInput key={f.key} field={f} onPick={placePicker(meta, f, setPlace)} />
        ))}
        {fields.some((f) => f.secret) && (
          <p className="text-xs text-muted-foreground">
            {scope === "team" ? t("page.secretTeam") : t("page.secretMine")}
          </p>
        )}
        <BotChoice
          meta={meta}
          legend={builtin ? t("general.chooseBots") : t("general.letBots")}
          chosen={chosen}
          onChange={setChosen}
        />
        {local && <Alert theme="danger">{local}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            {t("common:cancel")}
          </Button>
          <Button type="submit" size="sm" loading={busy} disabled={busy}>
            {verb}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** Edits the user's own settings. Stored values are never sent back, so a blank field keeps what is saved. */
function SettingsForm({
  meta,
  hasToken,
  onSaved,
}: {
  meta: PluginMeta;
  hasToken: boolean;
  onSaved: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const pluginsApi = usePluginApi();
  const scope = usePluginScope();
  const github = meta.id === "github";
  // Until the person picks a box, it follows what is saved, so it updates after a save or a removal.
  const [picked, setPicked] = useState<GithubMethod>();
  const method = picked ?? (hasToken ? "token" : "cli");
  // "" is "keep current setting": which place is saved is not known, so every field shows.
  const [place, setPlace] = useState("");
  useEffect(() => setPicked(undefined), [hasToken]);
  const cli = github && method === "cli";
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string>();
  const [saved, setSaved] = useState<string>();
  // Picking the CLI while a token is saved asks first: the token is revoked, so the choice is stored by removing it.
  const [asking, setAsking] = useState(false);
  function choose(m: GithubMethod) {
    if (m === "cli" && hasToken) return setAsking(true);
    setAsking(false);
    setPicked(m);
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const config: Record<string, string> = {};
    for (const field of meta.fields) config[field.key] = String(f.get(field.key) ?? "").trim();
    setBusy(true);
    setLocal(undefined);
    setSaved(undefined);
    try {
      const { changed } = await pluginsApi.configure(meta.id, config);
      form.reset();
      setSaved(changed ? t("page.saved") : t("page.nothingChanged"));
      onSaved();
    } catch (x) {
      setLocal(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  async function useCli() {
    setBusy(true);
    setLocal(undefined);
    setSaved(undefined);
    try {
      await pluginsApi.disconnect(meta.id);
      setAsking(false);
      setSaved(t("page.savedCli"));
      onSaved();
    } catch (x) {
      setLocal(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title={t("page.settings")} description={settingsText(meta, scope)}>
      <form
        onSubmit={(e) => void submit(e)}
        className="space-y-3 text-sm"
        aria-label={t("page.settingsForm", { name: meta.name })}
      >
        {github && <GithubAuth method={method} onChange={choose} />}
        {!cli &&
          fieldsFor(meta, place).map((f) => (
            <FieldInput key={f.key} field={f} editing onPick={placePicker(meta, f, setPlace)} />
          ))}
        {local && <Alert theme="danger">{local}</Alert>}
        {saved && <Alert theme="success">{saved}</Alert>}
        {asking && (
          <div
            role="group"
            aria-label={t("page.useCliRegion")}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-2 text-xs"
          >
            <span>{t("page.useCliQuestion")}</span>
            <span className="flex gap-1">
              <Button
                type="button"
                size="xs"
                variant="destructive"
                loading={busy}
                disabled={busy}
                onClick={() => void useCli()}
              >
                {t("page.useCli")}
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => setAsking(false)}>
                {t("common:cancel")}
              </Button>
            </span>
          </div>
        )}
        {!cli && (
          <div className="flex justify-end">
            <Button type="submit" size="sm" loading={busy} disabled={busy}>
              {t("common:save")}
            </Button>
          </div>
        )}
      </form>
    </Panel>
  );
}

/** Which bots may use this configuration of the plugin. Changes are saved as you toggle. */
function BotsSection({ meta, onError }: { meta: PluginMeta; onError: (m: string) => void }) {
  const { t } = useTranslation(["plugins"]);
  const pluginsApi = usePluginApi();
  const scope = usePluginScope();
  const qc = useQueryClient();
  // Per bot: whether this configuration is on, and whether the other one is on too (then the bot asks which to use).
  const bindings = useQuery(pluginsQueries.bindings());
  // The bots a page at a time; the ones that already use the plugin show whatever page they are on.
  const picker = useBotPicker(
    undefined,
    Object.entries(bindings.data ?? {}).flatMap(([botId, on]) =>
      on.some((c) => c.id === meta.id) ? [botId] : [],
    ),
  );
  const bots = picker.bots;
  const loadError = bindings.error ?? picker.error;
  useEffect(() => {
    if (loadError) onError(errorMessage(loadError));
    // `onError` is usually an inline function; the message only matters when the error changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadError]);
  const byBot = picker.listed ? bindings.data : undefined;
  const bound =
    byBot &&
    Object.fromEntries(
      bots.map((b) => {
        const mine = (byBot[b.id] ?? []).filter((c) => c.id === meta.id);
        return [
          b.id,
          { on: mine.some((c) => c.scope === scope), other: mine.some((c) => c.scope !== scope) },
        ] as const;
      }),
    );
  async function toggle(id: string, on: boolean) {
    try {
      await pluginsApi.setBound(id, meta.id, on);
      setBoundInCache(qc, id, meta.id, scope, on);
    } catch (e) {
      onError(errorMessage(e));
    }
  }
  return (
    <Panel
      title={t("page.bots")}
      description={
        scope === "team"
          ? t("page.botsTeam", { name: meta.name })
          : t("page.botsMine", { name: meta.name })
      }
    >
      {!bound ? (
        <Empty>{t("general.loading")}</Empty>
      ) : bots.length === 0 ? (
        <Empty>{t("page.noBots")}</Empty>
      ) : (
        <ul className="space-y-2">
          {bots.map((b) => {
            const detail = [
              b.kind === "chief" ? t("page.chief") : t("page.specialist"),
              b.visibility === "team" ? t("page.team") : t("page.private"),
              b.model,
              bound[b.id]?.on && bound[b.id]?.other
                ? scope === "team"
                  ? t("page.alsoOwn", { name: meta.name })
                  : t("page.alsoTeam", { name: meta.name })
                : undefined,
            ].filter(Boolean);
            return (
              <li key={b.id}>
                <ToggleCard
                  leading={<BotAvatar bot={b} size={40} />}
                  title={b.name}
                  description={shownBotRole(b)}
                  detail={detail.join(" · ")}
                  label={t("general.canUse", { bot: b.name, plugin: meta.name })}
                  checked={Boolean(bound[b.id]?.on)}
                  onChange={(on) => void toggle(b.id, on)}
                />
              </li>
            );
          })}
        </ul>
      )}
      <BotPickerPages picker={picker} />
    </Panel>
  );
}

/** What is already set up: connection status, the plugin's own connect flow, sharing and the tools it gives bots. */
function ConnectionSection({
  meta,
  canManage,
  probe,
  onTest,
  onPair,
  onError,
}: {
  meta: PluginMeta;
  /** The user's own configuration, or the team's when they are the administrator. Members only see the team's status. */
  canManage: boolean;
  probe?: Probe | undefined;
  onTest: () => void;
  onPair: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const p = probe === "loading" ? undefined : probe;
  return (
    <Panel
      title={t("page.connection")}
      action={
        <span className="flex items-center gap-2">
          <StatusBadge probe={probe} />
          <Button size="sm" variant="outline" onClick={onTest}>
            {t("page.test")}
          </Button>
          {meta.id === "whatsapp" && canManage && (
            <Button size="sm" variant="outline" onClick={onPair}>
              {t("page.pair")}
            </Button>
          )}
        </span>
      }
    >
      <div className="space-y-3 text-sm">
        {p?.status.detail && (
          <p className={p.status.state === "connected" ? "text-primary" : "text-destructive"}>
            {p.status.detail}
          </p>
        )}
        {canManage && meta.id === "telegram" && (
          <TelegramConnect probe={p} onChanged={onTest} onError={onError} />
        )}
        {canManage && meta.id === "google" && (
          <GoogleConnect probe={p} onChanged={onTest} onError={onError} />
        )}
        {canManage && meta.id === "microsoft" && (
          <MicrosoftConnect probe={p} onChanged={onTest} onError={onError} />
        )}
        {canManage && meta.id === "reddit" && (
          <RedditConnect probe={p} onChanged={onTest} onError={onError} />
        )}
        {canManage && meta.id === "composio" && (
          <ComposioConnect probe={p} onChanged={onTest} onError={onError} />
        )}
        {canManage && meta.auth === "oauth" && !CUSTOM_OAUTH.has(meta.id) && (
          <OAuthConnect
            pluginId={meta.id}
            name={meta.name}
            setup={meta.kind === "mcp" ? "sign-in" : "keys"}
            probe={p}
            onChanged={onTest}
            onError={onError}
          />
        )}
        {canManage && meta.credentials && (
          <VaultGrants
            pluginId={meta.id}
            name={meta.name}
            probe={p}
            onChanged={onTest}
            onError={onError}
          />
        )}
        {p && p.tools.length > 0 && (
          <details open className="text-xs">
            <summary className="cursor-pointer font-medium">
              {t("page.tools", { count: p.tools.length })}
            </summary>
            <ul className="mt-1 max-h-48 space-y-0.5 overflow-auto">
              {p.tools.map((tool) => (
                <li key={tool.name}>
                  <code>{tool.name}</code>{" "}
                  <span className="text-muted-foreground">{tool.description}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  );
}

/** Individual / Shared switch: the plugin can be set up for you alone or once for the whole workspace. */
function ScopeSwitch({
  scope,
  onChange,
  haveMine,
  haveTeam,
}: {
  scope: PluginScope;
  onChange: (s: PluginScope) => void;
  haveMine: boolean;
  haveTeam: boolean;
}) {
  const { t } = useTranslation(["plugins"]);
  return (
    <ChoiceBoxes
      label={t("page.configuration")}
      value={scope}
      onChange={onChange}
      options={[
        {
          value: "mine",
          label: t("page.individual"),
          badge: haveMine ? t("page.setUp") : undefined,
          icon: UserIcon,
          hint: t("page.individualHint"),
        },
        {
          value: "team",
          label: t("page.shared"),
          badge: haveTeam ? t("page.setUp") : undefined,
          icon: UsersThreeIcon,
          hint: t("page.sharedHint"),
        },
      ]}
    />
  );
}

/** One plugin: install it, or (once installed) check, configure and remove it, for yourself (Individual) or for the workspace (Shared). */
export function PluginPage({ pluginId, isAdmin }: { pluginId: string; isAdmin: boolean }) {
  const { t } = useTranslation(["plugins", "common"]);
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const [pairing, setPairing] = useState(false);
  const [picked, setPicked] = useState<PluginScope>();
  const { catalog, installed, reload } = usePlugins(setError);
  const { probes, probe, forget } = useProbes();
  const meta = catalog?.find((c) => c.id === pluginId);
  const mine = installed?.find((i) => i.id === pluginId && i.sharing === "private");
  const team = installed?.find((i) => i.id === pluginId && i.sharing === "team");
  // Opens on the configuration that exists: yours first, then the team's.
  const scope: PluginScope = picked ?? (!mine && team ? "team" : "mine");
  const current = scope === "team" ? team : mine;
  const canManage = scope === "mine" || isAdmin;
  const api = useMemo(() => pluginsApiFor(scope), [scope]);
  // Remote and native plugins are checked on arrival; local commands (npx) only when asked, since a check starts the process.
  useEffect(() => {
    if (current && meta?.transport !== "stdio" && !probes[probeKey(pluginId, scope)])
      void probe(pluginId, scope);
  }, [current, meta, probes, pluginId, scope, probe]);

  const toList = () => void navigate({ to: "/studio/$tab", params: { tab: "plugins" } });
  async function remove() {
    try {
      await api.remove(pluginId);
      forget(pluginId, scope);
      await reload();
      if (!(scope === "mine" ? team : mine)) toList();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-5 p-4 md:p-8">
        <Link
          to="/studio/$tab"
          params={{ tab: "plugins" }}
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden className="size-4" /> {t("page.all")}
        </Link>
        {error && <Alert theme="danger">{error}</Alert>}
        {catalog === undefined || installed === undefined ? (
          <Loading />
        ) : !meta ? (
          <Empty>{t("page.notFound", { id: pluginId })}</Empty>
        ) : (
          <PluginScopeProvider value={scope}>
            <header className="flex items-start gap-3 border-b pb-5">
              <PluginIcon id={meta.id} name={meta.icon} className="size-10 shrink-0" />
              <div className="min-w-0 flex-1">
                <h1 className="flex flex-wrap items-center gap-2 text-2xl text-balance">
                  {meta.name}
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
                    {categoryName(meta.category)}
                  </span>
                  {meta.builtin && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-foreground">
                      {t("page.builtIn")}
                    </span>
                  )}
                </h1>
                <p className="text-sm text-pretty text-muted-foreground">{meta.description}</p>
                {meta.docsUrl && (
                  <a
                    href={meta.docsUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="mt-1 inline-flex items-center gap-1 text-xs underline"
                  >
                    {t("page.docs")} <ArrowSquareOutIcon aria-hidden className="size-3" />
                  </a>
                )}
              </div>
            </header>
            <>
              <ScopeSwitch
                scope={scope}
                onChange={setPicked}
                haveMine={Boolean(mine)}
                haveTeam={Boolean(team)}
              />
              {!current ? (
                !canManage ? (
                  <Empty>{t("page.notSetUp", { name: meta.name })}</Empty>
                ) : meta.id === "telegram" ? (
                  <TelegramInstall meta={meta} onClose={toList} onDone={() => void reload()} />
                ) : meta.id === "whatsapp" ? (
                  <WhatsappInstall
                    meta={meta}
                    onClose={toList}
                    onInstalled={() => {
                      void reload();
                      setPairing(true);
                    }}
                  />
                ) : (
                  <InstallForm
                    key={scope}
                    meta={meta}
                    onCancel={toList}
                    onDone={() => void reload()}
                  />
                )
              ) : (
                <>
                  {scope === "team" && !canManage && (
                    <p className="text-xs text-muted-foreground">{t("page.managedByAdmin")}</p>
                  )}
                  <ConnectionSection
                    meta={meta}
                    canManage={canManage}
                    probe={probes[probeKey(pluginId, scope)]}
                    onTest={() => void probe(pluginId, scope)}
                    onPair={() => setPairing(true)}
                    onError={setError}
                  />
                  {canManage && meta.fields.length > 0 && (
                    <SettingsForm
                      key={scope}
                      meta={meta}
                      hasToken={Boolean(current.hasSecret)}
                      onSaved={() => {
                        void reload();
                        void probe(pluginId, scope);
                      }}
                    />
                  )}
                  <BotsSection meta={meta} onError={setError} />
                  {canManage && (
                    <Panel
                      title={t("common:remove")}
                      description={
                        scope === "team"
                          ? t("page.removeTeam", { name: meta.name })
                          : t("page.removeMine", { name: meta.name })
                      }
                    >
                      <ConfirmButton
                        label={t("common:remove")}
                        question={
                          scope === "team"
                            ? t("page.removeTeamQuestion", { name: meta.name })
                            : t("page.removeMineQuestion", { name: meta.name })
                        }
                        confirmLabel={t("common:remove")}
                        onConfirm={remove}
                      />
                    </Panel>
                  )}
                </>
              )}
            </>
            <PluginServerSection pluginId={meta.id} isAdmin={isAdmin} />
          </PluginScopeProvider>
        )}
      </div>
      {pairing && (
        <WhatsappPairing
          onClose={() => setPairing(false)}
          onPaired={() => void probe("whatsapp", scope)}
        />
      )}
    </div>
  );
}

/**
 * The part of a plugin's page that fixes it, without the page around it: connect and test, the plugin's settings, or the install form
 * when it is not set up yet. Inbox shows it inside a card, so a lost connection is repaired where the person is told about it.
 * `onChanged` runs after a save, an install or a connection, so the caller can look again at what it showed.
 */
export function PluginSetup({
  pluginId,
  isAdmin,
  onChanged,
}: {
  pluginId: string;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const [error, setError] = useState<string>();
  const [picked, setPicked] = useState<PluginScope>();
  const { catalog, installed, reload } = usePlugins(setError);
  const { probes, probe } = useProbes();
  const meta = catalog?.find((c) => c.id === pluginId);
  const mine = installed?.find((i) => i.id === pluginId && i.sharing === "private");
  const team = installed?.find((i) => i.id === pluginId && i.sharing === "team");
  const scope: PluginScope = picked ?? (!mine && team ? "team" : "mine");
  const current = scope === "team" ? team : mine;
  const canManage = scope === "mine" || isAdmin;
  // Checked on arrival, as on the page (a local command only when asked: a check starts the process).
  useEffect(() => {
    if (current && meta?.transport !== "stdio" && !probes[probeKey(pluginId, scope)])
      void probe(pluginId, scope);
  }, [current, meta, probes, pluginId, scope, probe]);
  const changed = () => {
    void reload();
    void probe(pluginId, scope);
    onChanged();
  };
  if (catalog === undefined || installed === undefined) return <Loading />;
  if (!meta) return <Empty>{t("page.notFound", { id: pluginId })}</Empty>;
  return (
    <div className="space-y-4">
      {error && <Alert theme="danger">{error}</Alert>}
      <PluginScopeProvider value={scope}>
        <div className="flex items-center gap-3">
          <PluginIcon id={meta.id} name={meta.icon} className="size-8 shrink-0" />
          <h3 className="text-base font-semibold">{meta.name}</h3>
        </div>
        <ScopeSwitch
          scope={scope}
          onChange={setPicked}
          haveMine={Boolean(mine)}
          haveTeam={Boolean(team)}
        />
        {!current ? (
          !canManage ? (
            <Empty>{t("page.notSetUp", { name: meta.name })}</Empty>
          ) : meta.id === "telegram" ? (
            <TelegramInstall meta={meta} onClose={changed} onDone={changed} />
          ) : meta.id === "whatsapp" ? (
            // Pairing a phone needs the full page.
            <Link
              to="/plugins/$pluginId"
              params={{ pluginId }}
              className="text-sm underline underline-offset-2"
            >
              {t("page.setUpOnPage", { name: meta.name })}
            </Link>
          ) : (
            <InstallForm key={scope} meta={meta} onCancel={changed} onDone={changed} />
          )
        ) : (
          <>
            <ConnectionSection
              meta={meta}
              canManage={canManage}
              probe={probes[probeKey(pluginId, scope)]}
              onTest={() => void probe(pluginId, scope)}
              onPair={() => {}}
              onError={setError}
            />
            {canManage && meta.fields.length > 0 && (
              <SettingsForm
                key={scope}
                meta={meta}
                hasToken={Boolean(current.hasSecret)}
                onSaved={changed}
              />
            )}
          </>
        )}
      </PluginScopeProvider>
    </div>
  );
}

import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { PickerPages } from "@/components/picker-pages";
import { Button, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";

import {
  chatClient,
  errorMessage,
  PROVIDERS,
  type Bot,
  type Provider,
  type RequiredConnection,
  type Requirement,
} from "./chat-client";
import { chatQueries } from "./chat-queries";
import { connectionsQueries } from "../studio/studio-queries";

export const KEY_PATTERN = /^[a-z0-9_-]{1,32}$/;
/** Brand names. `compatible` is not one: `providerName` writes it in the language shown. */
const PROVIDER_NAME: Record<Exclude<Provider, "compatible">, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  github: "GitHub",
};
const providerName = (p: Provider) =>
  p === "compatible" ? t("chat:accounts.ownServer") : PROVIDER_NAME[p];
const STATUS_KEY = {
  ready: "accounts.status.ready",
  missing: "accounts.status.missing",
  unusable: "accounts.status.unusable",
} as const satisfies Record<Requirement["status"], string>;

const NONE: Requirement[] = [];

/** One account the bot needs, and the person's own accounts of that provider to choose from. */
function RequirementRow({
  requirement: r,
  onBind,
}: {
  requirement: Requirement;
  onBind: (connectionId: string) => void;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const [q, setQ] = useState("");
  const list = useInfiniteQuery({
    ...connectionsQueries.pick(r.provider, q.trim()),
    // The options stay while a search is on its way.
    placeholderData: keepPreviousData,
  });
  // The one in use stays listed on any page and in any search, so what was saved is what shows.
  const chosen = r.status === "ready" ? r.connection : null;
  const found = flatItems(list.data);
  const options = chosen && !found.some((c) => c.id === chosen.id) ? [chosen, ...found] : found;
  return (
    <li className="min-w-0 space-y-1 rounded-md border bg-card p-3">
      <p>
        <code>{r.key}</code> · {providerName(r.provider)} ·{" "}
        <span className={r.status === "ready" ? "" : "text-destructive"}>
          {t(STATUS_KEY[r.status])}
        </span>
      </p>
      <Select
        title={t("accounts.useMine")}
        container="mt-0.5"
        required={false}
        value={chosen?.id ?? ""}
        onChange={(e) => onBind(e.target.value)}
        disabled={options.length === 0}
        placeholder={
          options.length
            ? t("accounts.choose")
            : t("accounts.noActive", { provider: providerName(r.provider) })
        }
        options={options.map((c) => ({ value: c.id, label: c.label }))}
      />
      <PickerPages
        label={t("accounts.search", { provider: providerName(r.provider) })}
        q={q}
        onSearch={setQ}
        long={(list.data?.pages.length ?? 0) > 1 || list.hasNextPage}
        hasMore={list.hasNextPage}
        loadingMore={list.isFetchingNextPage}
        more={() => void list.fetchNextPage()}
      />
    </li>
  );
}

/** Required accounts: owners edit the list; every user (owner or not) binds their own account to each requirement. */
export function BotAccounts({ bot, onBotChange }: { bot: Bot; onBotChange: (b: Bot) => void }) {
  const { t } = useTranslation(["chat", "common"]);
  const [draft, setDraft] = useState<RequiredConnection[]>(bot.requiredConnections ?? []);
  const qc = useQueryClient();
  const reqsQuery = chatQueries.requirements(bot.id, bot.version);
  const reqs = useQuery({ ...reqsQuery, placeholderData: keepPreviousData }).data ?? NONE;
  const accounts = useInfiniteQuery(connectionsQueries.list()).data?.pages[0];
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => setDraft(bot.requiredConnections ?? []), [bot.requiredConnections]);

  const invalid =
    draft.some((r) => !KEY_PATTERN.test(r.key)) ||
    new Set(draft.map((r) => r.key)).size !== draft.length;
  async function save() {
    setError(undefined);
    setStatus(undefined);
    try {
      onBotChange(await chatClient.updateBot(bot.id, bot.version, { requiredConnections: draft }));
      setStatus(t("accounts.saved"));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function bind(key: string, connectionId: string) {
    if (!connectionId) return;
    setError(undefined);
    setStatus(undefined);
    try {
      await chatClient.bindConnection(bot.id, key, connectionId);
      setStatus(t("accounts.chosen"));
      await qc.invalidateQueries({ queryKey: ["bots", bot.id, "requirements"] });
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  if (!bot.canEdit && reqs.length === 0) return null;
  return (
    <section aria-label={t("accounts.label")} className="space-y-4 rounded-xl border bg-card p-5">
      <h3 className="text-base font-semibold tracking-tight">{t("accounts.title")}</h3>
      {accounts && !accounts.configured && (
        <p className="text-xs text-muted-foreground">{t("accounts.notConfigured")}</p>
      )}
      {reqs.length === 0 && <p className="text-xs text-muted-foreground">{t("accounts.none")}</p>}
      <ul className="space-y-2">
        {reqs.map((r) => (
          <RequirementRow key={r.key} requirement={r} onBind={(id) => void bind(r.key, id)} />
        ))}
      </ul>
      {bot.canEdit && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("accounts.editHelp")}</p>
          {draft.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-1">
              <Input
                title={t("accounts.key", { number: i + 1 })}
                hiddenLabel
                container="w-32"
                aria-invalid={!KEY_PATTERN.test(r.key)}
                value={r.key}
                onChange={(e) =>
                  setDraft(draft.map((x, k) => (k === i ? { ...x, key: e.target.value } : x)))
                }
              />
              <Select
                title={t("accounts.provider", { number: i + 1 })}
                hiddenLabel
                container="w-36"
                required={false}
                value={r.provider}
                onChange={(e) =>
                  setDraft(
                    draft.map((x, k) =>
                      k === i ? { ...x, provider: e.target.value as Provider } : x,
                    ),
                  )
                }
                options={PROVIDERS.map((p) => ({ value: p, label: providerName(p) }))}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setDraft(draft.filter((_, k) => k !== i))}
              >
                {t("common:remove")}
                <span className="sr-only">{t("accounts.removeSuffix", { number: i + 1 })}</span>
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={draft.length >= 8}
              onClick={() => setDraft([...draft, { key: "", provider: "anthropic" }])}
            >
              {t("accounts.add")}
            </Button>
            <Button type="button" size="sm" disabled={invalid} onClick={() => void save()}>
              {t("accounts.save")}
            </Button>
          </div>
          {invalid && draft.length > 0 && (
            <p className="text-xs text-destructive">{t("accounts.invalid")}</p>
          )}
        </div>
      )}
      <p role="status" className="text-xs">
        {status}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}

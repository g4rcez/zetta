import { useQuery } from "@tanstack/react-query";
import { isAccountEngine, type SharedAccount } from "@zetta/core/engine-accounts";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { EngineLogo } from "@/components/engine-logo";
import { Button, Select } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { modelOptions } from "../chat/bot-presets";
import { errorMessage } from "../chat/chat-client";
import {
  engineAccountsApi,
  engineAccountsQueries,
  type BotEngineChoice as Choice,
  type EngineAccount,
} from "./engine-accounts-api";
import { BotFallbackAccounts } from "./bot-fallback-accounts";
import { engineName } from "./engine-choices";
import { thinkingOptions } from "./thinking";

/** "My default account for this engine". */
const MY_DEFAULT = "default";

/** What each answer to "who else runs on this account" means. */
const SHARED_HELP_KEY = {
  asker: "engineAccounts:choice.askerHelp",
  owner_in_rooms: "engineAccounts:choice.roomsHelp",
  everyone: "engineAccounts:choice.everyoneHelp",
} as const satisfies Record<SharedAccount, string>;

type FormProps = {
  choice: Choice;
  accounts: EngineAccount[];
  /** The workspace's accounts: the bot's owner may name one for it. */
  workspace: EngineAccount[];
};
function ChoiceForm({ choice, accounts, workspace }: FormProps) {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const [account, setAccount] = useState(choice.accountId ?? MY_DEFAULT);
  const [shared, setShared] = useState<SharedAccount>(choice.sharedAccount);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setAccount(choice.accountId ?? MY_DEFAULT);
    setShared(choice.sharedAccount);
  }, [choice]);

  const used = choice.default.harness;
  const mine = accounts.filter((a) => a.engine === used && a.state === "active");
  const ofWorkspace = workspace.filter((a) => a.engine === used);
  const covered = ofWorkspace.some((a) => a.use === "workspace" && a.state === "active");
  // The one already chosen stays listed when it is signed out, so the page never reads as if another were in use.
  const named = choice.owner
    ? ofWorkspace.filter((a) => a.state === "active" || a.id === choice.accountId)
    : [];
  const offered = [
    ...mine.map((a) => ({ value: a.id, label: a.label })),
    ...named.map((a) => ({
      value: a.id,
      label: t(a.state === "active" ? "choice.ofWorkspace" : "choice.ofWorkspaceSignedOut", {
        name: a.label,
      }),
    })),
  ];
  const picked = offered.some((o) => o.value === account) ? account : MY_DEFAULT;
  const mineChanged = account !== (choice.accountId ?? MY_DEFAULT);
  const dirty = mineChanged || shared !== choice.sharedAccount;

  async function save() {
    setBusy(true);
    try {
      // Sent only when it changed: a chosen account that has since signed out must not block changing who runs on it.
      if (mineChanged)
        await engineAccountsApi.saveChoice(choice.botId, {
          accountId: picked === MY_DEFAULT ? null : picked,
        });
      if (choice.owner && shared !== choice.sharedAccount)
        await engineAccountsApi.saveShared(choice.botId, shared);
      toast.success(t("choice.saved"));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <Select
        title={t("choice.account")}
        required={false}
        value={picked}
        onChange={(e) => setAccount(e.target.value)}
        options={[
          {
            value: MY_DEFAULT,
            label: mine.length
              ? t("choice.myDefault")
              : covered
                ? t("choice.workspaceDefault")
                : t("choice.noAccountYet"),
          },
          ...offered,
        ]}
      />
      {mine.length === 0 && picked === MY_DEFAULT && (
        <p className="text-xs text-pretty text-muted-foreground">
          {t(covered ? "choice.covered" : "choice.none", { engine: engineName(used) })}{" "}
          <Link to="/studio/$tab" params={{ tab: "accounts" }} className="underline">
            <Trans t={t} i18nKey="choice.connectInStudio" values={{ gt: ">" }} />
          </Link>
          .
        </p>
      )}
      {choice.owner && (
        <div className="space-y-1">
          <Select
            title={t("choice.usedFor")}
            required={false}
            value={shared}
            onChange={(e) => setShared(e.target.value as SharedAccount)}
            options={[
              { value: "asker", label: t("choice.asker") },
              { value: "owner_in_rooms", label: t("choice.rooms") },
              { value: "everyone", label: t("choice.everyone") },
            ]}
          />
          <p className="text-xs text-pretty text-muted-foreground">{t(SHARED_HELP_KEY[shared])}</p>
          {shared !== "asker" && (
            <p className="text-xs text-pretty text-warn">{t("choice.codeWarning")}</p>
          )}
        </div>
      )}
      <Button type="button" size="sm" disabled={busy || !dirty} onClick={() => void save()}>
        {t("common:save")}
      </Button>
      {isAccountEngine(used) && (
        <BotFallbackAccounts
          botId={choice.botId}
          candidates={[
            ...mine,
            ...(choice.owner ? ofWorkspace.filter((a) => a.state === "active") : []),
          ]}
        />
      )}
    </div>
  );
}

/** The configuration of someone else's bot, to read: only its owner changes it. */
function BotConfiguration({ config }: { config: Choice["default"] }) {
  const { t } = useTranslation(["engineAccounts"]);
  const { harness, model, effort } = config;
  const modelLabel = modelOptions(harness, model).find((o) => o.value === (model ?? ""))?.label;
  const levels = thinkingOptions(harness);
  const level = levels.find((o) => o.value === effort)?.label ?? t("thinking.default");
  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">{t("choice.engine")}</dt>
      <dd className="flex items-center gap-2">
        <EngineLogo harness={harness} size={16} />
        {engineName(harness)}
      </dd>
      <dt className="text-muted-foreground">{t("choice.model")}</dt>
      <dd>{modelLabel}</dd>
      {levels.length > 0 && (
        <>
          <dt className="text-muted-foreground">{t("choice.thinking")}</dt>
          <dd>{level}</dd>
        </>
      )}
    </dl>
  );
}

/**
 * Which account pays for one bot. Its engine, model and thinking level are its owner's, set in the bot's general settings. The owner
 * chooses here which of their accounts runs it, and who pays in a room. Anyone else reads the configuration and, when they are the one
 * who pays, chooses which of their accounts.
 */
export function BotEngineChoice({ botId }: { botId: string }) {
  const { t } = useTranslation(["engineAccounts"]);
  const choice = useQuery(engineAccountsQueries.choice(botId));
  const list = useQuery(engineAccountsQueries.list());
  if (!choice.data || !list.data) return null;
  const { owner, ownerPays } = choice.data;
  const title = owner ? t("choice.ownerTitle") : t("choice.title");
  return (
    <section aria-label={title} className="space-y-3">
      <header>
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-xs text-pretty text-muted-foreground">
          {owner
            ? t("choice.ownerHint")
            : ownerPays
              ? t("choice.ownerPaysHint")
              : t("choice.otherHint")}
        </p>
      </header>
      {!owner && <BotConfiguration config={choice.data.default} />}
      {!ownerPays && (
        <ChoiceForm
          choice={choice.data}
          accounts={list.data.accounts}
          workspace={list.data.workspace}
        />
      )}
    </section>
  );
}

import { useQuery } from "@tanstack/react-query";
import type { SharedAccount } from "@zetta/core/engine-accounts";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { EngineLogo } from "@/components/engine-logo";
import { Button, Select } from "@/components/ui";
import { toast } from "@/lib/notify";

import { modelOptions } from "../chat/bot-presets";
import { errorMessage } from "../chat/chat-client";
import {
  engineAccountsApi,
  engineAccountsQueries,
  type BotEngineChoice as Choice,
  type EngineAccount,
} from "./engine-accounts-api";
import { engineName } from "./engine-choices";
import { thinkingOptions } from "./thinking";

/** "My default account for this engine". */
const MY_DEFAULT = "default";

/** What each answer to "who else runs on this account" means. */
const SHARED_HELP: Record<SharedAccount, string> = {
  asker:
    "Others run this bot on an account of their own. In a room it runs on the account of whoever opened the room.",
  owner_in_rooms:
    "People in a room with this bot need no account of their own: their messages count against this account.",
  everyone:
    "Everyone who talks to this bot runs on this account, and their messages count against it. They need none of their own.",
};

type FormProps = {
  choice: Choice;
  accounts: EngineAccount[];
  /** The workspace's accounts: the bot's owner may name one for it. */
  workspace: EngineAccount[];
};
function ChoiceForm({ choice, accounts, workspace }: FormProps) {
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
      label: `Workspace · ${a.label}${a.state === "active" ? "" : " (signed out)"}`,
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
      toast.success("Saved.");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <Select
        title="Account"
        required={false}
        value={picked}
        onChange={(e) => setAccount(e.target.value)}
        options={[
          {
            value: MY_DEFAULT,
            label: mine.length
              ? "My account in use for this engine"
              : covered
                ? "The workspace's account in use"
                : "No account of mine yet",
          },
          ...offered,
        ]}
      />
      {mine.length === 0 && picked === MY_DEFAULT && (
        <p className="text-xs text-pretty text-muted-foreground">
          {covered
            ? `You have none of your own for ${engineName(used)}: this runs on the workspace's account.`
            : `You have no account for ${engineName(used)}.`}{" "}
          <Link to="/studio/$tab" params={{ tab: "accounts" }} className="underline">
            Connect one in Studio &gt; Accounts
          </Link>
          .
        </p>
      )}
      {choice.owner && (
        <div className="space-y-1">
          <Select
            title="This account is used"
            required={false}
            value={shared}
            onChange={(e) => setShared(e.target.value as SharedAccount)}
            options={[
              { value: "asker", label: "In my chats only" },
              { value: "owner_in_rooms", label: "In my chats, and for everyone in my rooms" },
              { value: "everyone", label: "For everyone who talks to this bot" },
            ]}
          />
          <p className="text-xs text-pretty text-muted-foreground">{SHARED_HELP[shared]}</p>
          {shared !== "asker" && (
            <p className="text-xs text-pretty text-warn">
              A bot with code access can read the sign-in it runs on, so whoever can chat with it
              may get at this account.
            </p>
          )}
        </div>
      )}
      <Button type="button" size="sm" disabled={busy || !dirty} onClick={() => void save()}>
        Save
      </Button>
    </div>
  );
}

/** The configuration of someone else's bot, to read: only its owner changes it. */
function BotConfiguration({ config }: { config: Choice["default"] }) {
  const { harness, model, effort } = config;
  const modelLabel = modelOptions(harness, model).find((o) => o.value === (model ?? ""))?.label;
  const levels = thinkingOptions(harness);
  const level = levels.find((o) => o.value === effort)?.label ?? "Engine default";
  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">Engine</dt>
      <dd className="flex items-center gap-2">
        <EngineLogo harness={harness} size={16} />
        {engineName(harness)}
      </dd>
      <dt className="text-muted-foreground">Model</dt>
      <dd>{modelLabel}</dd>
      {levels.length > 0 && (
        <>
          <dt className="text-muted-foreground">Thinking</dt>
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
  const choice = useQuery(engineAccountsQueries.choice(botId));
  const list = useQuery(engineAccountsQueries.list());
  if (!choice.data || !list.data) return null;
  const { owner, ownerPays } = choice.data;
  const title = owner ? "Your account for this bot" : "How this bot runs";
  return (
    <section aria-label={title} className="space-y-3">
      <header>
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-xs text-pretty text-muted-foreground">
          {owner
            ? "Which account runs this bot, yours or the workspace's, and who else runs on it."
            : ownerPays
              ? "This bot runs on its owner's engine and account, so you need no account of your own for it."
              : "This bot is someone else's, and its owner sets how it runs. What you send counts against your account."}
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

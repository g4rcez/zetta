import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import {
  type AccountEngine,
  type AccountKind,
  type AccountScope,
  isAccountEngine,
  KEY_PROVIDER_LABELS,
  type KeyProvider,
  type SignInMethod,
} from "@zetta/core/engine-accounts";
import { useEffect, useState, type FormEvent } from "react";

import { Button, Input, Select } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { errorMessage } from "../chat/chat-client";
import { formText } from "../shared/form-data";
import { Badge, ConfirmButton } from "../shared/ui";
import {
  engineAccountsApi,
  engineAccountsQueries,
  type EngineAccount,
  type SignIn,
} from "./engine-accounts-api";
import { harnessQueries } from "../studio/studio-queries";
import { signInText } from "./sign-in-text";

const KIND_KEY = {
  login: "engineAccounts:account.kindLogin",
  token: "engineAccounts:account.kindToken",
  api_key: "engineAccounts:account.kindApiKey",
} as const satisfies Record<AccountKind, string>;

const describe = (account: EngineAccount) =>
  account.kind === "api_key" && account.provider && account.provider in KEY_PROVIDER_LABELS
    ? translate("engineAccounts:account.providerKey", {
        provider: KEY_PROVIDER_LABELS[account.provider as KeyProvider],
      })
    : translate(KIND_KEY[account.kind]);

type AccountRowProps = { account: EngineAccount; several: boolean };
/** One connected account: what it is, whether it is the one in use, and the way out. */
function AccountRow({ account, several }: AccountRowProps) {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const [busy, setBusy] = useState(false);
  const act = (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    return work()
      .then(() => void toast.success(done))
      .catch((e) => void toast.error(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="truncate font-medium">{account.label}</span>
        <span className="text-muted-foreground">{describe(account)}</span>
        {account.state === "signed_out" ? (
          <Badge tone="warning">{t("account.signedOut")}</Badge>
        ) : (
          account.use === "default" && several && <Badge tone="success">{t("account.inUse")}</Badge>
        )}
      </span>
      <span className="flex items-center gap-2">
        {account.state === "signed_out" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(
                async () => {
                  const now = await engineAccountsApi.check(account.id);
                  if (now?.state !== "active") throw new Error(t("account.stillSignedOut"));
                },
                t("account.worksAgain", { name: account.label }),
              )
            }
          >
            {t("common:tryAgain")}
          </Button>
        )}
        {account.use !== "default" && account.state === "active" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(
                () => engineAccountsApi.setDefault(account.id),
                t("account.isInUse", { name: account.label }),
              )
            }
          >
            {t("account.useThis")}
          </Button>
        )}
        <ConfirmButton
          label={t("account.disconnect")}
          size="xs"
          question={t("account.disconnectQuestion", { name: account.label })}
          confirmLabel={t("account.disconnect")}
          onConfirm={() =>
            act(
              () => engineAccountsApi.remove(account.id),
              t("account.disconnected", { name: account.label }),
            )
          }
        />
      </span>
      {account.state === "signed_out" && (
        <p className="basis-full text-pretty text-muted-foreground">
          {account.kind === "login" ? t("account.goneLogin") : t("account.goneSecret")}
        </p>
      )}
    </li>
  );
}

type WorkspaceAccountRowProps = {
  account: EngineAccount;
  label: string;
  mayManage: boolean;
  /** The workspace has more than one for this engine, so which one is in use is said. */
  several: boolean;
};
/**
 * An account an administrator connected for the whole workspace. Everyone sees it; only an administrator picks the one in use or
 * disconnects it.
 */
function WorkspaceAccountRow({ account, label, mayManage, several }: WorkspaceAccountRowProps) {
  const { t } = useTranslation(["engineAccounts"]);
  const [busy, setBusy] = useState(false);
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2 py-1.5"
      aria-label={t("workspace.label", { engine: label, name: account.label })}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="font-medium">{t("workspace.account")}</span>
        {several && <span className="truncate">{account.label}</span>}
        <span className="text-muted-foreground">{describe(account)}</span>
        {account.state === "signed_out" ? (
          <Badge tone="warning">{t("account.signedOut")}</Badge>
        ) : (
          account.use === "workspace" &&
          several && <Badge tone="success">{t("account.inUse")}</Badge>
        )}
      </span>
      {mayManage && (
        <span className="flex items-center gap-2">
          {account.use !== "workspace" && account.state === "active" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void engineAccountsApi
                  .setWorkspaceDefault(account.id)
                  .then(() => void toast.success(t("workspace.isInUse", { name: account.label })))
                  .catch((e) => void toast.error(errorMessage(e)))
                  .finally(() => setBusy(false));
              }}
            >
              {t("account.useThis")}
            </Button>
          )}
          <ConfirmButton
            label={t("account.disconnect")}
            size="xs"
            question={
              several
                ? t("workspace.disconnectOneOfSeveral", { name: account.label })
                : t("workspace.disconnectOnly")
            }
            confirmLabel={t("account.disconnect")}
            onConfirm={() =>
              engineAccountsApi
                .removeForWorkspace(account.id)
                .then(() => void toast.success(t("workspace.disconnected")))
                .catch((e) => void toast.error(errorMessage(e)))
            }
          />
        </span>
      )}
    </li>
  );
}

type GuidedProps = {
  engine: AccountEngine;
  method: Extract<SignInMethod, { way: "guided" }>;
  scope: AccountScope;
  onDone: (accountId?: string) => void;
};
/**
 * A guided sign-in: the server runs the engine's own sign-in and this shows its link, its one-time code when it has one, and takes the
 * code the person pastes back. The page asks the server how it goes every second and a half, until it ends.
 */
function GuidedSignIn({ engine, method, scope, onDone }: GuidedProps) {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const [id, setId] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  // A code that was sent is not asked for again: the CLI answers by finishing or by refusing it.
  const [sent, setSent] = useState<"waiting" | "sent">("waiting");
  const running = useQuery({
    queryKey: ["engine-accounts", "sign-in", id],
    queryFn: () => engineAccountsApi.signIn(id!),
    enabled: Boolean(id),
    // The person is on the sign-in page in another tab while this runs: keep asking, so the page is right when they come back.
    refetchIntervalInBackground: true,
    refetchInterval: (query) => {
      const state = (query.state.data as SignIn | undefined)?.state;
      return state === "starting" || state === "waiting" || state === undefined ? 1500 : false;
    },
  });
  const signIn = running.data;
  const state = signIn?.state;
  const accountId = signIn?.accountId ?? undefined;
  useEffect(() => {
    if (state !== "done") return;
    toast.success(t("guided.connected"));
    void engineAccountsApi.refresh();
    onDone(accountId);
  }, [state, accountId, onDone, t]);

  async function start() {
    setStarting(true);
    setError(undefined);
    setSent("waiting");
    try {
      setId((await engineAccountsApi.startSignIn(engine, method.id, scope)).id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = formText(new FormData(event.currentTarget), "code").trim();
    if (!id || !text) return;
    setSending(true);
    setError(undefined);
    try {
      await engineAccountsApi.sendCode(id, text);
      setSent("sent");
      await running.refetch();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }
  const cancel = () => {
    if (id) void engineAccountsApi.cancelSignIn(id).catch(() => undefined);
    setId(undefined);
  };

  if (!id || state === "failed" || state === "cancelled")
    return (
      <div className="space-y-2">
        <p className="text-sm text-pretty text-muted-foreground">
          {signInText(engine, method).help}
        </p>
        {state === "failed" && (
          <Alert theme="danger">{signIn?.message ?? t("guided.failed")}</Alert>
        )}
        {error && <Alert theme="danger">{error}</Alert>}
        <Button type="button" size="sm" disabled={starting} onClick={() => void start()}>
          {starting
            ? t("guided.starting")
            : state === "failed"
              ? t("guided.again")
              : t("guided.start")}
        </Button>
      </div>
    );
  return (
    <div className="space-y-3" aria-busy={state === "starting"}>
      {!signIn?.url ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("guided.startingOnServer")}
        </p>
      ) : (
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          <li>
            {t("guided.approve")}{" "}
            <a
              href={signIn.url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline"
            >
              {t("guided.openPage")}
            </a>
          </li>
          {signIn.code && (
            <li>
              {t("guided.enterCode")}{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-base">
                {signIn.code}
              </code>
            </li>
          )}
          {signIn.input === "code" && sent === "sent" ? (
            <li role="status">{t("guided.codeSent")}</li>
          ) : signIn.input === "code" ? (
            <li>
              <form className="flex flex-wrap items-end gap-2" onSubmit={send}>
                <div className="min-w-56 flex-1">
                  <Input
                    title={t("guided.codeField")}
                    name="code"
                    autoComplete="off"
                    spellCheck={false}
                    required
                  />
                </div>
                <Button type="submit" size="sm" disabled={sending}>
                  {sending ? t("guided.sending") : t("guided.sendCode")}
                </Button>
              </form>
            </li>
          ) : (
            <li>{t("guided.comeBack")}</li>
          )}
        </ol>
      )}
      {error && <Alert theme="danger">{error}</Alert>}
      <Button type="button" size="sm" variant="ghost" onClick={cancel}>
        {t("common:cancel")}
      </Button>
    </div>
  );
}

type PasteProps = {
  engine: AccountEngine;
  method: Extract<SignInMethod, { way: "paste" }>;
  /** False when this server cannot store a secret yet. */
  sealed: boolean;
  scope: AccountScope;
  onDone: (accountId?: string) => void;
};
/** A pasted token or key. It is sealed in the browser before it is sent, and never shown again. */
function PasteSecret({ engine, method, sealed, scope, onDone }: PasteProps) {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const providers = method.providers ?? [];
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError(undefined);
    try {
      const account = await engineAccountsApi.paste({
        engine,
        method: method.id,
        secret: formText(data, "secret").trim(),
        label: formText(data, "label").trim(),
        for: scope,
        ...(method.kind === "api_key"
          ? { provider: formText(data, "provider") || providers[0] || "" }
          : {}),
      });
      toast.success(t("paste.connected"));
      onDone(account.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      // The field never keeps the secret, saved or not.
      form.reset();
      setBusy(false);
    }
  }
  if (!sealed)
    return <p className="text-sm text-pretty text-muted-foreground">{t("paste.notSealed")}</p>;
  return (
    <form className="space-y-3" onSubmit={save}>
      <p className="text-sm text-pretty text-muted-foreground">{signInText(engine, method).help}</p>
      {providers.length > 1 && (
        <Select
          title={t("paste.whose")}
          name="provider"
          required={false}
          defaultValue={providers[0]}
          options={providers.map((p) => ({ value: p, label: KEY_PROVIDER_LABELS[p] }))}
        />
      )}
      <Input
        title={method.kind === "token" ? t("paste.token") : t("paste.key")}
        name="secret"
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        data-1p-ignore
        required
      />
      <Input title={t("paste.name")} name="label" autoComplete="off" maxLength={80} />
      {error && <Alert theme="danger">{error}</Alert>}
      <Button type="submit" size="sm" disabled={busy}>
        {busy ? t("common:saving") : t("paste.connect")}
      </Button>
    </form>
  );
}

type ConnectProps = {
  engine: AccountEngine;
  methods: readonly SignInMethod[];
  sealed: boolean;
  /** `workspace`: an administrator connects the account everyone here with none of their own runs on. */
  scope: AccountScope;
  /** `accountId`: the account just connected. None when the person closed it. */
  onClose: (accountId?: string) => void;
};
/** The ways to connect an account to one engine. With several, the person picks one first. */
function Connect({ engine, methods, sealed, scope, onClose }: ConnectProps) {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const [chosen, setChosen] = useState(methods.length === 1 ? methods[0]!.id : "");
  const method = methods.find((m) => m.id === chosen);
  return (
    <div className="space-y-3 rounded-md border p-3">
      {scope === "workspace" && (
        <p className="text-pretty text-muted-foreground">{t("connect.forWorkspace")}</p>
      )}
      {methods.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("connect.how")}>
          {methods.map((m) => (
            <Button
              key={m.id}
              type="button"
              size="sm"
              variant={m.id === chosen ? "default" : "outline"}
              aria-pressed={m.id === chosen}
              onClick={() => setChosen(m.id)}
            >
              {signInText(engine, m).label}
            </Button>
          ))}
        </div>
      )}
      {method?.way === "guided" && (
        <GuidedSignIn
          key={method.id}
          engine={engine}
          method={method}
          scope={scope}
          onDone={onClose}
        />
      )}
      {method?.way === "paste" && (
        <PasteSecret
          key={method.id}
          engine={engine}
          method={method}
          sealed={sealed}
          scope={scope}
          onDone={onClose}
        />
      )}
      {!method && <p className="text-sm text-muted-foreground">{t("connect.choose")}</p>}
      <Button type="button" size="sm" variant="ghost" onClick={() => onClose()}>
        {t("common:close")}
      </Button>
    </div>
  );
}

/**
 * The person's own accounts for one engine, under that engine's row in Studio > Accounts: what is connected, which one is in use, and
 * the ways to connect another. With no account the person's bots run on the server's own sign-in, while the server allows it.
 */
export function EngineAccountArea({
  engine,
  label,
  onConnected,
}: {
  engine: string;
  label: string;
  /** The person connected an account of their own. */
  onConnected?: (accountId: string) => void;
}) {
  const { t } = useTranslation(["engineAccounts"]);
  const { data } = useQuery(engineAccountsQueries.list());
  const { data: harnesses } = useQuery(harnessQueries.list());
  const [open, setOpen] = useState<AccountScope | null>(null);
  if (!data || !isAccountEngine(engine)) return null;
  const mine = data.accounts.filter((a) => a.engine === engine);
  const shared = data.workspace.filter((a) => a.engine === engine);
  const covered = shared.some((a) => a.use === "workspace" && a.state === "active");
  const methods = data.methods[engine] ?? [];
  const blocked = data.runtime === "needs_container";
  const status = harnesses?.find((h) => h.harness === engine);
  // Connecting comes after installing: without the program there is nothing to sign in to or to run.
  const missing = status?.status === "not_installed";
  // Where each person has a CLI folder of their own, there is no sign-in of the server for everyone to share.
  const shares = data.serverLogin === "allowed" && !status?.perUserLogin;
  if (missing && !mine.length && !shared.length) return null;
  return (
    <div className="space-y-2 text-sm">
      {mine.length > 0 ? (
        <ul className="space-y-1" aria-label={t("area.yours", { engine: label })}>
          {mine.map((account) => (
            <AccountRow key={account.id} account={account} several={mine.length > 1} />
          ))}
        </ul>
      ) : (
        <p className="text-pretty text-muted-foreground">
          {covered
            ? t("area.covered")
            : shares
              ? t("area.shares")
              : data.serverLogin === "allowed"
                ? t("area.notShared")
                : t("area.required")}
        </p>
      )}
      {shared.length > 0 && (
        <ul className="space-y-1" aria-label={t("area.workspace", { engine: label })}>
          {shared.map((account) => (
            <WorkspaceAccountRow
              key={account.id}
              account={account}
              label={label}
              mayManage={data.mayConnectForWorkspace}
              several={shared.length > 1}
            />
          ))}
        </ul>
      )}
      {blocked && (
        <p className="text-pretty text-muted-foreground">{t("account.needsContainer")}</p>
      )}
      {missing ? null : open && !blocked ? (
        <Connect
          engine={engine}
          methods={methods}
          sealed={data.sealed}
          scope={open}
          onClose={(accountId) => {
            setOpen(null);
            if (accountId && open === "mine") onConnected?.(accountId);
          }}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={blocked}
            onClick={() => setOpen("mine")}
          >
            {mine.length ? t("area.connectAnother") : t("area.connectMine")}
          </Button>
          {data.mayConnectForWorkspace && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={blocked}
              onClick={() => setOpen("workspace")}
            >
              {shared.length ? t("area.anotherForWorkspace") : t("area.oneForWorkspace")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

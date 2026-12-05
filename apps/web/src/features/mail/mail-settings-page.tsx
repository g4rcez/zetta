import { Alert } from "@g4rcez/components/alert";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { Button, Input, Radiobox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { errorMessage } from "../chat/chat-client";
import { useBot } from "../chat/use-bots";
import { ConfirmButton } from "../shared/ui";
import { mailApi, mailQueries, type Mailbox, type Sending } from "./mail-api";
import { CopyAddress } from "./bot-address-section";
import { StateBox } from "./mail-states";
import {
  draftOfMailbox,
  sameServers,
  saveFailure,
  ServerFieldset,
  serverFields,
  type SaveFailure,
  type ServerDraft,
  type ServerProblem,
} from "./mail-servers";

type Owner = "none" | "bot";
type Saved = { kind: "ok" | "error"; text: string };

function Result({ saved }: { saved: Saved | undefined }) {
  if (!saved) return null;
  return (
    <p
      role={saved.kind === "error" ? "alert" : "status"}
      className={
        saved.kind === "error" ? "text-sm text-destructive" : "text-sm text-muted-foreground"
      }
    >
      {saved.text}
    </p>
  );
}

/** Label, which bot owns the mailbox, and whether bots may send from it. Saved together. */
function GeneralForm({ mailbox }: { mailbox: Mailbox }) {
  const { t } = useTranslation(["mail", "common"]);
  const qc = useQueryClient();
  const [label, setLabel] = useState(mailbox.label);
  const [owner, setOwner] = useState<Owner>(mailbox.ownerBotId ? "bot" : "none");
  const [botId, setBotId] = useState(mailbox.ownerBotId ?? "");
  const [sending, setSending] = useState<Sending>(mailbox.sending);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved>();
  const { bot: current } = useBot(mailbox.ownerBotId);
  // The address of a bot belongs to that bot: there is no choice of owner, and nothing here changes it.
  const own = mailbox.kind === "provisioned";
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!own && owner === "bot" && !botId)
      return setSaved({ kind: "error", text: t("settings.pickBot") });
    setBusy(true);
    setSaved(undefined);
    try {
      await mailApi.update(mailbox.id, {
        label: label.trim(),
        ...(own ? {} : { botId: owner === "bot" ? botId : null }),
        sending,
      });
      await qc.invalidateQueries({ queryKey: ["mail", "mailboxes"] });
      setSaved({ kind: "ok", text: t("settings.saved") });
    } catch (x) {
      setSaved({ kind: "error", text: errorMessage(x) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form aria-label={t("settings.general")} onSubmit={(e) => void save(e)} className="space-y-5">
      <h2 className="text-base font-medium">{t("settings.general")}</h2>
      <Input
        title={t("settings.name")}
        name="label"
        maxLength={120}
        placeholder={mailbox.address}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      {own && current && (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t("settings.whoAnswers")}</p>
          <BotIdentity bot={current} size={24} sub={shownBotRole(current)} />
        </div>
      )}
      {!own && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("settings.whoAnswers")}</legend>
          {current && owner === "bot" && botId === current.id && (
            <BotIdentity bot={current} size={24} sub={shownBotRole(current)} />
          )}
          <Radiobox name="owner" checked={owner === "none"} onChange={() => setOwner("none")}>
            {t("settings.noBot")}
          </Radiobox>
          <Radiobox name="owner" checked={owner === "bot"} onChange={() => setOwner("bot")}>
            {t("settings.myBot")}
          </Radiobox>
          {owner === "bot" && (
            <SearchBotSelect label={t("settings.bot")} value={botId} onChange={setBotId} />
          )}
        </fieldset>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("settings.sending")}</legend>
        <div className="flex gap-6">
          <Radiobox name="sending" checked={sending === "on"} onChange={() => setSending("on")}>
            {t("settings.on")}
          </Radiobox>
          <Radiobox name="sending" checked={sending === "off"} onChange={() => setSending("off")}>
            {t("settings.off")}
          </Radiobox>
        </div>
        <p className="text-xs text-pretty text-muted-foreground">{t("settings.sendingHelp")}</p>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? t("common:saving") : t("common:save")}
        </Button>
        <Result saved={saved} />
      </div>
    </form>
  );
}

/** The servers and the password. The server checks them again before it saves; a blank password keeps the saved one. */
function ConnectionForm({ mailbox }: { mailbox: Mailbox }) {
  const { t } = useTranslation(["mail"]);
  const qc = useQueryClient();
  const saved0 = draftOfMailbox(mailbox.servers);
  const [servers, setServers] = useState<ServerDraft>(saved0);
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<ServerProblem>();
  const [failure, setFailure] = useState<SaveFailure>();
  const [done, setDone] = useState<Saved>();
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setFailure(undefined);
    setProblem(undefined);
    setDone(undefined);
    const checked = serverFields(servers);
    if (!checked.ok) return setProblem(checked.problem);
    const changed = !sameServers(servers, saved0);
    if (!changed && !password) return setDone({ kind: "ok", text: t("settings.unchanged") });
    setBusy(true);
    try {
      await mailApi.update(mailbox.id, changed ? checked.fields : {}, password || undefined);
      setPassword("");
      await qc.invalidateQueries({ queryKey: ["mail"] });
      setDone({ kind: "ok", text: t("settings.checked") });
    } catch (x) {
      const f = saveFailure(x);
      if (f.field === "password") setPassword("");
      setFailure(f);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      aria-label={t("settings.connection")}
      onSubmit={(e) => void save(e)}
      className="space-y-5"
    >
      <h2 className="text-base font-medium">{t("settings.serversTitle")}</h2>
      {mailbox.state === "needs_auth" && <Alert theme="warn">{t("settings.refused")}</Alert>}
      {mailbox.state === "error" && mailbox.lastError && (
        <Alert theme="danger">{mailbox.lastError}</Alert>
      )}
      <ServerFieldset
        draft={servers}
        onChange={(patch) => setServers((s) => ({ ...s, ...patch }))}
        {...(problem ? { problem } : {})}
        {...(failure?.field === "servers" ? { serversError: failure.message } : {})}
      />
      <Input
        title={t("settings.newPassword")}
        name="password"
        type="password"
        autoComplete="off"
        placeholder={t("settings.keepPassword")}
        value={password}
        error={failure?.field === "password" ? failure.message : undefined}
        onChange={(e) => setPassword(e.target.value)}
      />
      {failure?.field === "form" && <Alert theme="danger">{failure.message}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? t("settings.checking") : t("settings.checkAndSave")}
        </Button>
        <Result saved={done} />
      </div>
    </form>
  );
}

/**
 * Who may write to a bot's own address: the only kind of mailbox that has this field. Mail from an address on the list that the provider
 * vouches for (DMARC passes) starts a turn of the bot, which can answer that person only. Anyone else's mail is kept and the bot ignores it.
 */
function SendersForm({ mailbox }: { mailbox: Mailbox }) {
  const { t } = useTranslation(["mail", "common"]);
  const qc = useQueryClient();
  const saved0 = mailbox.allowedSenders.join(", ");
  const [text, setText] = useState(saved0);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved>();
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSaved(undefined);
    try {
      const list = text
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await mailApi.update(mailbox.id, { allowedSenders: list });
      await qc.invalidateQueries({ queryKey: ["mail", "mailboxes"] });
      setSaved({ kind: "ok", text: t("settings.saved") });
    } catch (x) {
      setSaved({ kind: "error", text: errorMessage(x) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      aria-label={t("settings.whoMayWrite")}
      onSubmit={(e) => void save(e)}
      className="space-y-4"
    >
      <h2 className="text-base font-medium">{t("settings.whoMayWrite")}</h2>
      <Input
        title={t("settings.allowed")}
        name="allowedSenders"
        autoComplete="off"
        // Not translated: example addresses.
        placeholder="ana@example.com, @example.org"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <p className="text-xs text-pretty text-muted-foreground">{t("settings.allowedHelp")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? t("common:saving") : t("common:save")}
        </Button>
        <Result saved={saved} />
      </div>
    </form>
  );
}

/** What a bot's own address has instead of servers and a password: the installation runs it, so there is nothing to enter. */
function AddressConnection({ mailbox }: { mailbox: Mailbox }) {
  const { t } = useTranslation(["mail"]);
  return (
    <section aria-label={t("settings.connection")} className="space-y-3">
      <h2 className="text-base font-medium">{t("settings.address")}</h2>
      <CopyAddress address={mailbox.address} />
      <p className="text-sm text-pretty text-muted-foreground">{t("settings.addressNote")}</p>
      {mailbox.state === "retired" && <Alert theme="warn">{t("settings.addressRetired")}</Alert>}
    </section>
  );
}

/** The kinds of mailbox that are an account connected in a plugin, and what each calls its provider and its mail. */
const ACCOUNT_KINDS = {
  google: { name: "Google", mail: "Gmail" },
  microsoft: { name: "Microsoft", mail: "Outlook" },
} as const;
const accountKind = (m: Mailbox) =>
  m.kind === "google" || m.kind === "microsoft" ? m.kind : undefined;

/** What an account mailbox (Google, Microsoft) has instead of servers and a password: the sign-in lives in the plugin. */
function AccountConnection({
  mailbox,
  kind,
}: {
  mailbox: Mailbox;
  kind: keyof typeof ACCOUNT_KINDS;
}) {
  const { t } = useTranslation(["mail"]);
  const name = ACCOUNT_KINDS[kind].name;
  return (
    <section aria-label={t("settings.connection")} className="space-y-4">
      <h2 className="text-base font-medium">{t("settings.connection")}</h2>
      <p className="text-sm text-pretty text-muted-foreground">
        {t("settings.account", { provider: name, address: mailbox.address })}
      </p>
      {mailbox.state === "needs_auth" && (
        <Alert theme="warn">
          {mailbox.lastError ?? t("settings.signInAgain", { provider: name })}
        </Alert>
      )}
      {mailbox.state === "error" && mailbox.lastError && (
        <Alert theme="danger">{mailbox.lastError}</Alert>
      )}
      <Link
        to="/plugins/$pluginId"
        params={{ pluginId: kind }}
        className="inline-flex h-8 items-center rounded-md border border-field px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {t("openPlugin", { provider: name })}
      </Link>
    </section>
  );
}

function RemoveSection({ mailbox }: { mailbox: Mailbox }) {
  const { t } = useTranslation(["mail", "common"]);
  const qc = useQueryClient();
  const account = accountKind(mailbox);
  const names = account ? ACCOUNT_KINDS[account] : undefined;
  const own = mailbox.kind === "provisioned";
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  async function remove() {
    setError(undefined);
    try {
      await mailApi.remove(mailbox.id);
      await qc.invalidateQueries({ queryKey: ["mail", "mailboxes"] });
      await navigate({ to: "/mail" });
    } catch (x) {
      setError(errorMessage(x));
    }
  }
  const brand = names ? { provider: names.name, mail: names.mail } : undefined;
  return (
    <section aria-label={t("settings.removeSection")} className="space-y-3">
      <h2 className="text-base font-medium">
        {names ? t("settings.hideTitle") : t("settings.removeTitle")}
      </h2>
      <p className="text-sm text-pretty text-muted-foreground">
        {own
          ? t("settings.removeOwn")
          : brand
            ? t("settings.removeAccount", brand)
            : t("settings.removeImap")}
      </p>
      <ConfirmButton
        label={names ? t("settings.hideButton") : t("settings.removeButton")}
        question={
          own
            ? t("settings.askOwn", { address: mailbox.address })
            : brand
              ? t("settings.askAccount", { address: mailbox.address, ...brand })
              : t("settings.askImap", { address: mailbox.address })
        }
        confirmLabel={names ? t("settings.hide") : t("common:remove")}
        variant="destructive"
        onConfirm={remove}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}

export function MailSettingsPage({ mailboxId }: { mailboxId: string }) {
  const { t } = useTranslation(["mail", "common"]);
  const boxes = useQuery(mailQueries.mailboxes());
  const mailbox = boxes.data?.find((m) => m.id === mailboxId);
  let body;
  if (boxes.isPending)
    body = (
      <p role="status" className="text-sm text-muted-foreground">
        {t("common:loading")}
      </p>
    );
  else if (boxes.isError) body = <Alert theme="danger">{errorMessage(boxes.error)}</Alert>;
  else if (!mailbox) body = <StateBox title={t("notHere")}>{t("settings.removed")}</StateBox>;
  else
    body = (
      <>
        <GeneralForm key={`${mailbox.id}:general`} mailbox={mailbox} />
        <hr className="border-border" />
        {mailbox.kind === "provisioned" && (
          <>
            <SendersForm key={`${mailbox.id}:senders`} mailbox={mailbox} />
            <hr className="border-border" />
          </>
        )}
        {mailbox.kind === "provisioned" ? (
          <AddressConnection key={`${mailbox.id}:connection`} mailbox={mailbox} />
        ) : accountKind(mailbox) ? (
          <AccountConnection
            key={`${mailbox.id}:connection`}
            mailbox={mailbox}
            kind={accountKind(mailbox)!}
          />
        ) : (
          <ConnectionForm key={`${mailbox.id}:connection`} mailbox={mailbox} />
        )}
        <hr className="border-border" />
        <RemoveSection mailbox={mailbox} />
      </>
    );
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 md:p-8">
        <Link
          to="/mail/$mailboxId"
          params={{ mailboxId }}
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          {t("settings.back")}
        </Link>
        <header>
          <h1 className="text-2xl text-balance">{t("settings.title")}</h1>
          {mailbox && <p className="text-sm text-muted-foreground">{mailbox.address}</p>}
        </header>
        {body}
      </div>
    </div>
  );
}

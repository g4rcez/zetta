import { Alert } from "@g4rcez/components/alert";
import { CheckCircleIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";

import { BotIdentity, useBotIdentity } from "@/components/bot-identity";
import { Button, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import {
  installationApi,
  installationQueries,
  type Installation,
  type NetworkMode,
} from "../onboarding/installation-api";
import { InvitationManager } from "../identity/invitation-manager";
import { LayaSwitch } from "../studio/laya-switch";
import { BotMailSettings } from "../studio/bot-mail-settings";
import { PhoneSetupLink } from "../phone/phone-setup";
import { TranscribeSettings } from "../studio/transcribe-settings";
import { UpdateCheckSetting } from "../studio/update-check-setting";
import { MAIL_PRESETS } from "../studio/sources";
import { call, sendSealed } from "./chat-client";
import { errorMessage } from "./chat-client";
import type { FormCardData } from "./form-card-data";
import { MailConnectCard } from "../mail/mail-connect-card";
import { RoutineTriggers } from "../routines/routine-triggers";
import { formText } from "../shared/form-data";

type Phase = "ready" | "busy" | "done" | "dismissed";

/**
 * A form the chief opened because the model must not see what goes in it (a secret, a sign-in, a typed confirmation). The server built
 * the card; the person fills it in and it calls the same API as the settings page, with their own session.
 */
export function FormCard({ data }: { data: FormCardData }) {
  // Renders again when the language changes: the titles of `FORM` are translated as they are read.
  useTranslation(["chat"]);
  const bot = useBotIdentity(data.botId ?? "", data.botName ?? "");
  const [phase, setPhase] = useState<Phase>("ready");
  if (phase === "dismissed") return null;
  const form = FORM[data.form];
  return (
    <section
      aria-label={form.title(data)}
      className="my-1 space-y-3 rounded-lg border bg-card p-3 text-sm"
    >
      <header className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 font-medium">{form.title(data)}</h3>
        {data.botId && (
          <BotIdentity
            bot={bot}
            size={20}
            sub={t("chat:formCard.asks")}
            className="w-auto flex-none"
          />
        )}
      </header>
      {phase === "done" ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CheckCircleIcon aria-hidden weight="fill" className="size-4 text-success" />
          {form.done(data)}
        </p>
      ) : (
        form.body({
          data,
          busy: phase === "busy",
          setBusy: (b) => setPhase(b ? "busy" : "ready"),
          onDone: () => setPhase("done"),
          onCancel: () => setPhase("dismissed"),
        })
      )}
    </section>
  );
}

type Props = {
  data: FormCardData;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDone: () => void;
  onCancel: () => void;
};
const FORM: Record<
  FormCardData["form"],
  {
    title: (d: FormCardData) => string;
    done: (d: FormCardData) => string;
    body: (p: Props) => ReactNode;
  }
> = {
  invite: {
    title: () => t("chat:formCard.invite.title"),
    done: () => t("chat:formCard.done"),
    body: () => <InvitationManager />,
  },
  installation: {
    title: () => t("chat:formCard.installation.title"),
    done: () => t("chat:formCard.installation.done"),
    body: (p) => <InstallationForm {...p} />,
  },
  source_login: {
    title: (d) =>
      d.prefill.kind === "x"
        ? t("chat:formCard.source.titleX")
        : t("chat:formCard.source.titleEmail"),
    done: () => t("chat:formCard.source.done"),
    body: (p) => <SourceLoginForm {...p} />,
  },
  routine_triggers: {
    title: (d) =>
      d.prefill.routineTitle !== undefined
        ? t("chat:formCard.routine.title", { routine: d.prefill.routineTitle })
        : t("chat:formCard.routine.titleUnnamed"),
    done: () => t("chat:formCard.done"),
    body: (p) => (
      <RoutineTriggers
        routineId={p.data.prefill.routineId ?? ""}
        paused={p.data.prefill.status === "paused"}
      />
    ),
  },
  mailbox: {
    title: () => t("chat:formCard.mailbox.title"),
    done: () => t("chat:formCard.mailbox.done"),
    body: (p) => <MailConnectCard {...p} />,
  },
  connection: {
    title: (d) => t("chat:formCard.connection.title", { provider: d.prefill.provider ?? "" }),
    done: () => t("chat:formCard.connection.done"),
    body: (p) => <ConnectionForm {...p} />,
  },
};

const PROVIDERS = ["anthropic", "openai", "google", "openrouter", "github"] as const;
function ConnectionForm({ data, busy, setBusy, onDone, onCancel }: Props) {
  const { t } = useTranslation(["chat"]);
  const provider = PROVIDERS.find((p) => p === data.prefill.provider) ?? "openai";
  const [label, setLabel] = useState(data.prefill.label ?? provider);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string>();
  const qc = useQueryClient();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await sendSealed(`connection.create:${provider}`, { secret }, (sealed) =>
        call("/api/connections", "POST", { provider, label: label.trim(), sealed }),
      );
      void qc.invalidateQueries({ queryKey: ["connections"] });
      onDone();
    } catch (x) {
      setError(errorMessage(x));
      setBusy(false);
    } finally {
      setSecret(""); // the key field is always cleared
    }
  }
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="space-y-3"
      aria-label={t("formCard.connection.title", { provider })}
    >
      <p className="text-muted-foreground">{t("formCard.connection.help")}</p>
      <Input
        title={t("formCard.connection.name")}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      <Input
        title={t("formCard.connection.key", { provider })}
        type="password"
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
        autoComplete="off"
      />
      {error && <Alert theme="danger">{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
          {t("formCard.notNow")}
        </Button>
        <Button
          type="submit"
          size="sm"
          loading={busy}
          disabled={busy || secret.length < 8 || !label.trim()}
        >
          {t("formCard.connection.save")}
        </Button>
      </div>
    </form>
  );
}

function InstallationForm({ onCancel }: Props) {
  const { t } = useTranslation(["chat", "common"]);
  const [error, setError] = useState<string>();
  return (
    <div className="space-y-4">
      <LayaSwitch onError={setError} />
      <TranscribeSettings />
      <BotMailSettings />
      <PhoneSetupLink />
      <UpdateCheckSetting onError={setError} />
      <NetworkMode onError={setError} />
      {error && <Alert theme="danger">{error}</Alert>}
      <div className="flex justify-end">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          {t("common:close")}
        </Button>
      </div>
    </div>
  );
}

/** Who can reach this server. The server reads it once at boot, so a change needs a restart; the card says so. */
function NetworkMode({ onError }: { onError: (m: string) => void }) {
  const saved = useQuery(installationQueries.get()).data;
  return saved ? <NetworkForm saved={saved} onError={onError} /> : null;
}

/** The draft starts from the saved value and is never replaced by a refetch while the person types. */
function NetworkForm({ saved, onError }: { saved: Installation; onError: (m: string) => void }) {
  const { t } = useTranslation(["chat"]);
  const [mode, setMode] = useState<NetworkMode>(saved.networkMode);
  const [publicUrl, setPublicUrl] = useState(saved.publicUrl ?? "");
  const [busy, setBusy] = useState(false);
  const restart = saved.restartRequired;
  const dirty =
    mode !== saved.networkMode ||
    (mode === "network" && publicUrl.trim() !== (saved.publicUrl ?? ""));
  async function save() {
    setBusy(true);
    try {
      // `patch` stores the saved installation in the cache.
      await installationApi.patch({
        networkMode: mode,
        publicUrl: mode === "network" ? publicUrl.trim() : null,
      });
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2" aria-label={t("formCard.network.title")}>
      <h4 className="font-medium">{t("formCard.network.title")}</h4>
      <Select
        title={t("formCard.network.who")}
        required={false}
        value={mode}
        onChange={(e) => setMode(e.target.value as NetworkMode)}
        options={[
          { value: "local", label: t("formCard.network.local") },
          { value: "network", label: t("formCard.network.network") },
        ]}
      />
      {mode === "network" && (
        <>
          <Input
            title={t("formCard.network.address")}
            type="url"
            value={publicUrl}
            onChange={(e) => setPublicUrl(e.target.value)}
            // Not translated: a sample address.
            placeholder="https://zetta.example.com"
          />
          <p className="text-xs text-muted-foreground">{t("formCard.network.addressHelp")}</p>
        </>
      )}
      {restart && <Alert theme="warn">{t("formCard.network.restart")}</Alert>}
      <Button
        type="button"
        size="sm"
        loading={busy}
        disabled={busy || !dirty || (mode === "network" && !publicUrl.trim())}
        onClick={() => void save()}
      >
        {t("formCard.network.save")}
      </Button>
    </section>
  );
}

/** An email (IMAP) or X source: the login is sealed into a connection first, and the source keeps only a reference to it. */
function SourceLoginForm({ data, busy, setBusy, onDone, onCancel }: Props) {
  const { t } = useTranslation(["chat"]);
  const kind = data.prefill.kind === "x" ? "x" : "email";
  const [preset, setPreset] = useState<(typeof MAIL_PRESETS)[number]["id"]>("gmail");
  const mail = MAIL_PRESETS.find((p) => p.id === preset)!;
  const [error, setError] = useState<string>();
  const qc = useQueryClient();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      const label = formText(f, "label").trim();
      const { connection } = await sendSealed(
        `connection.create:${kind}`,
        { secret: formText(f, "secret") },
        (sealed) =>
          call<{ connection: { id: string } }>("/api/connections", "POST", {
            provider: kind,
            // Not translated: "X" is the product's name.
            label:
              kind === "email" ? t("formCard.source.mailboxConnection", { label }) : `${label} (X)`,
            sealed,
          }),
      );
      void qc.invalidateQueries({ queryKey: ["connections"] });
      await call(
        "/api/sources",
        "POST",
        kind === "email"
          ? {
              kind,
              label,
              connectionId: connection.id,
              host: preset === "custom" ? formText(f, "host") : mail.host,
              user: formText(f, "user"),
              mailbox: String(f.get("mailbox") || "INBOX"),
            }
          : {
              kind,
              label,
              connectionId: connection.id,
              mode: formText(f, "mode"),
              value: formText(f, "value"),
            },
      );
      onDone();
    } catch (x) {
      setError(errorMessage(x));
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="space-y-3"
      aria-label={t("formCard.source.form")}
    >
      <Input
        title={t("formCard.source.name")}
        name="label"
        required
        maxLength={100}
        defaultValue={data.prefill.label}
      />
      {kind === "email" ? (
        <>
          <Select
            title={t("formCard.source.provider")}
            required={false}
            value={preset}
            onChange={(e) => setPreset(e.target.value as typeof preset)}
            options={MAIL_PRESETS.map((p) => ({ value: p.id, label: p.name }))}
          />
          {preset === "custom" ? (
            <Input
              title={t("formCard.source.imapHost")}
              name="host"
              required
              // Not translated: a sample host name.
              placeholder="imap.example.com"
            />
          ) : (
            <Input title={t("formCard.source.imapHost")} value={mail.host} readOnly />
          )}
          <Input
            title={t("formCard.source.email")}
            name="user"
            type="email"
            required
            autoComplete="off"
          />
          {/* Not translated: INBOX is the mailbox's own name in IMAP. */}
          <Input title={t("formCard.source.mailbox")} name="mailbox" placeholder="INBOX" />
          <Input
            title={t("formCard.source.appPassword")}
            name="secret"
            type="password"
            required
            autoComplete="new-password"
          />
          <p className="text-xs text-muted-foreground">{mail.help}</p>
        </>
      ) : (
        <>
          <Select
            title={t("formCard.source.follow")}
            required={false}
            name="mode"
            options={[
              { value: "user", label: t("formCard.source.userPosts") },
              { value: "search", label: t("formCard.source.searchQuery") },
            ]}
          />
          <Input
            title={t("formCard.source.handle")}
            name="value"
            required
            placeholder={t("formCard.source.handlePlaceholder")}
          />
          <Input
            title={t("formCard.source.token")}
            name="secret"
            type="password"
            required
            autoComplete="new-password"
          />
        </>
      )}
      {error && <Alert theme="danger">{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy}>
          {t("formCard.notNow")}
        </Button>
        <Button type="submit" size="sm" loading={busy} disabled={busy}>
          {t("formCard.source.add")}
        </Button>
      </div>
    </form>
  );
}

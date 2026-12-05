import { CheckCircleIcon, WarningIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useEffect, useState } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorCode, errorMessage } from "../chat/chat-client";
import { Check } from "./google-connect";
import { reasonKey, type Notice } from "./notice";
import { usePluginApi, type PluginTest } from "./plugins-api";

/** The permissions Zetta may ask for, as the server names them (plugins/microsoft/oauth.ts). Nothing that changes or deletes mail. */
const SCOPES = [
  {
    id: "Mail.Read",
    label: "plugins:microsoft.readMail",
    short: "plugins:microsoft.readMail",
  },
  {
    id: "Mail.Send",
    label: "plugins:microsoft.sendMailLong",
    short: "plugins:microsoft.sendMail",
  },
] as const;
const REASON_KEY = {
  ACCESS_DENIED: "plugins:microsoft.declined",
  INVALID_STATE: "plugins:general.linkExpired",
  STATE_EXPIRED: "plugins:general.signInTooLong",
  EXCHANGE_FAILED: "plugins:microsoft.rejected",
  NO_REFRESH_TOKEN: "plugins:microsoft.noRefreshToken",
  NO_EMAIL: "plugins:microsoft.noEmail",
  TOO_MANY_ACCOUNTS: "plugins:microsoft.tooMany",
  NOT_CONFIGURED: "plugins:microsoft.notConfigured",
  PASTE_INVALID: "plugins:microsoft.pasteInvalid",
} as const;
type NoticeKey =
  | (typeof REASON_KEY)[keyof typeof REASON_KEY]
  | "plugins:microsoft.connected"
  | "plugins:microsoft.failed";

type MicrosoftAccountInfo = {
  email: string;
  state: "connected" | "needs-auth";
  scopes: string[];
};

/** A public client's redirect cannot load: the person copies that page's address and pastes it here. */
function MicrosoftPasteStep({
  busy,
  onSubmit,
  onCancel,
}: {
  busy: boolean;
  onSubmit: (address: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const [address, setAddress] = useState("");
  return (
    <form
      className="space-y-2 rounded-md border p-3"
      aria-label={t("microsoft.finishRegion")}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(address);
      }}
    >
      <p className="text-xs text-muted-foreground">{t("microsoft.pasteHelp")}</p>
      <Input
        name="address"
        type="url"
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        // Not translated: what the address to paste looks like.
        placeholder="http://localhost:53682/?code=…&state=…"
        autoComplete="off"
        spellCheck={false}
        required
      />
      <div className="flex gap-2">
        <Button size="sm" type="submit" loading={busy} disabled={busy || !address.trim()}>
          {t("general.finish")}
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          {t("common:cancel")}
        </Button>
      </div>
    </form>
  );
}

/** One connected account: its email, what it may do, and a disconnect. */
function MicrosoftAccountCard({
  account,
  busy,
  onDisconnect,
}: {
  account: MicrosoftAccountInfo;
  busy: boolean;
  onDisconnect: (email: string) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const ok = account.state === "connected";
  return (
    <section
      className="flex flex-wrap items-center gap-2 rounded-lg border p-3"
      aria-label={t("microsoft.accountRegion", { email: account.email })}
    >
      {ok ? (
        <CheckCircleIcon aria-hidden className="size-4 shrink-0 text-primary" />
      ) : (
        <WarningIcon aria-hidden className="size-4 shrink-0 text-destructive" />
      )}
      <strong className="min-w-0 break-all text-sm">{account.email}</strong>
      <span className="text-xs text-muted-foreground">
        {ok
          ? SCOPES.filter((s) => account.scopes.includes(s.id))
              .map((s) => t(s.short))
              .join(", ") || t("general.noPermissions")
          : t("general.reconnectNeeded")}
      </span>
      <Button
        size="sm"
        variant="outline"
        className="ml-auto"
        onClick={() => onDisconnect(account.email)}
        disabled={busy}
      >
        {t("general.disconnect")}
      </Button>
    </section>
  );
}

/**
 * Studio > Plugins > Microsoft: the connected accounts, and the permissions to ask for when adding one. Sign-in goes through Microsoft's
 * consent screen; tokens never reach the browser. The accounts become mailboxes by themselves (Mail).
 */
export function MicrosoftConnect({
  probe,
  onChanged,
  onError,
}: {
  probe?: PluginTest;
  onChanged: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const pluginsApi = usePluginApi();
  const info = probe?.status.info as
    | { accounts?: MicrosoftAccountInfo[]; signIn?: { completion?: string } }
    | undefined;
  const accounts = info?.accounts ?? [];
  const [scopes, setScopes] = useState<Set<string>>(new Set(["Mail.Read"]));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice<NoticeKey>>();
  const [step, setStep] = useState<"idle" | "paste" | "dismissed">("idle");
  const pasting =
    step === "paste" || (step !== "dismissed" && info?.signIn?.completion === "paste");
  useEffect(() => {
    // A web client's redirect comes back to this page with only a flag, never a token.
    const q = new URLSearchParams(window.location.search);
    if (q.get("plugin") !== "microsoft") return;
    const reason = q.get("reason");
    setNotice(
      q.get("status") === "ok"
        ? { tone: "success", key: "plugins:microsoft.connected" }
        : { tone: "info", key: reasonKey(REASON_KEY, reason) ?? "plugins:microsoft.failed" },
    );
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function connect() {
    setBusy(true);
    setNotice(undefined);
    try {
      const r = await pluginsApi.connect("microsoft", { scopes: [...scopes] });
      if (r.authorizeUrl) {
        if (r.data?.completion === "paste") {
          window.open(r.authorizeUrl, "_blank", "noopener,noreferrer");
          setStep("paste");
        } else window.location.assign(r.authorizeUrl);
      }
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function complete(address: string) {
    setBusy(true);
    try {
      await pluginsApi.complete("microsoft", address);
      setStep("idle");
      setNotice({ tone: "success", key: "plugins:microsoft.connected" });
      onChanged();
    } catch (e) {
      const key = reasonKey(REASON_KEY, errorCode(e));
      setNotice(key ? { tone: "info", key } : { tone: "info", text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }
  async function disconnect(account: string) {
    setBusy(true);
    try {
      await pluginsApi.disconnect("microsoft", { account });
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const toggle = (id: string, on: boolean) => {
    const n = new Set(scopes);
    if (on) n.add(id);
    else n.delete(id);
    setScopes(n);
  };
  return (
    <div className="mt-3 space-y-3 border-t pt-3 text-sm" aria-label={t("microsoft.region")}>
      <p className="text-xs text-muted-foreground">
        {probe?.status.state === "error"
          ? probe.status.detail
          : accounts.length
            ? t("microsoft.eachMailbox")
            : t("microsoft.notConnected")}
      </p>
      {notice && <Alert theme={notice.tone}>{"key" in notice ? t(notice.key) : notice.text}</Alert>}
      {pasting && (
        <MicrosoftPasteStep
          busy={busy}
          onSubmit={(address) => void complete(address)}
          onCancel={() => setStep("dismissed")}
        />
      )}
      {accounts.map((a) => (
        <MicrosoftAccountCard
          key={a.email}
          account={a}
          busy={busy}
          onDisconnect={(email) => void disconnect(email)}
        />
      ))}
      <fieldset className="space-y-2 rounded-lg border bg-muted/20 p-3">
        <legend className="px-1 text-xs font-medium">{t("microsoft.permissions")}</legend>
        {SCOPES.map((s) => (
          <Check key={s.id} checked={scopes.has(s.id)} onChange={(on) => toggle(s.id, on)}>
            {t(s.label)}
          </Check>
        ))}
      </fieldset>
      <Button
        size="sm"
        onClick={() => void connect()}
        loading={busy}
        disabled={busy || !scopes.size}
      >
        {accounts.length ? t("general.connectAnother") : t("microsoft.signIn")}
      </Button>
    </div>
  );
}

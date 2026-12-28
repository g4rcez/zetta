import {
  CalendarIcon,
  ChartBarIcon,
  CheckCircleIcon,
  EnvelopeIcon,
  FileTextIcon,
  HardDriveIcon,
  MagnifyingGlassIcon,
  MegaphoneIcon,
  ShieldCheckIcon,
  TableIcon,
  WarningIcon,
  type Icon,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { AdvancedSection } from "@/components/advanced-section";
import { Button, Checkbox, Input } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { errorCode, errorMessage } from "../chat/chat-client";
import { reasonKey, type Notice } from "./notice";
import { usePluginApi, type PluginTest } from "./plugins-api";
import { Alert } from "@g4rcez/components/alert";

/** Native checkbox: the label stays beside the box and wraps under its own text, never under the box. */
export function Check({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Checkbox checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)}>
      <span className="min-w-0 text-sm leading-snug">{children}</span>
    </Checkbox>
  );
}

/** Google brand glyph (the four-colour "G"). */
export function GoogleLogo({ className = "size-5" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 48 48" className={className}>
      <path
        fill="#EA4335"
        d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z"
      />
      <path
        fill="#FBBC05"
        d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"
      />
    </svg>
  );
}
/** `api` is the Google Cloud API the service needs enabled in the user's own project (mirrors plugins/google/oauth.ts). */
const GROUPS = {
  Gmail: {
    icon: EnvelopeIcon,
    color: "text-[#EA4335]",
    hint: "plugins:google.hint.gmail",
    api: "gmail.googleapis.com",
  },
  Calendar: {
    icon: CalendarIcon,
    color: "text-[#4285F4]",
    hint: "plugins:google.hint.calendar",
    api: "calendar-json.googleapis.com",
  },
  Drive: {
    icon: HardDriveIcon,
    color: "text-[#34A853]",
    hint: "plugins:google.hint.drive",
    api: "drive.googleapis.com",
  },
  Docs: {
    icon: FileTextIcon,
    color: "text-[#4285F4]",
    hint: "plugins:google.hint.docs",
    api: "docs.googleapis.com",
  },
  Sheets: {
    icon: TableIcon,
    color: "text-[#0F9D58]",
    hint: "plugins:google.hint.sheets",
    api: "sheets.googleapis.com",
  },
  "Search Console": {
    icon: MagnifyingGlassIcon,
    color: "text-[#4285F4]",
    hint: "plugins:google.hint.searchConsole",
    api: "searchconsole.googleapis.com",
  },
  Analytics: {
    icon: ChartBarIcon,
    color: "text-[#E37400]",
    hint: "plugins:google.hint.analytics",
    api: "analyticsdata.googleapis.com",
  },
  "Google Ads": {
    icon: MegaphoneIcon,
    color: "text-[#4285F4]",
    hint: "plugins:google.hint.ads",
    api: "googleads.googleapis.com",
  },
} as const satisfies Record<string, { icon: Icon; color: string; hint: string; api: string }>;
type Group = keyof typeof GROUPS;
/** Analytics lists the properties through a second API, which is switched on apart. */
const SECOND_API: Partial<Record<Group, { name: string; api: string }>> = {
  Analytics: { name: "Analytics Admin", api: "analyticsadmin.googleapis.com" },
};
const GROUP_NAMES = Object.keys(GROUPS) as Group[];
/** A group is named after Google's product; only the calendar has a word of the language. */
const groupName = (group: Group) =>
  group === "Calendar" ? translate("plugins:google.calendar") : group;

/** Mirrors the server's scope ids (plugins/google/oauth.ts). Nothing is requested until the user ticks it. */
const SCOPES = [
  { id: "gmail.readonly", group: "Gmail", label: "plugins:google.scope.gmailReadonly" },
  { id: "gmail.compose", group: "Gmail", label: "plugins:google.scope.gmailCompose" },
  { id: "gmail.send", group: "Gmail", label: "plugins:google.scope.gmailSend" },
  {
    id: "calendar.events.readonly",
    group: "Calendar",
    label: "plugins:google.scope.eventsReadonly",
  },
  { id: "calendar.events", group: "Calendar", label: "plugins:google.scope.events" },
  { id: "calendar.readonly", group: "Calendar", label: "plugins:google.scope.calendarReadonly" },
  { id: "drive.readonly", group: "Drive", label: "plugins:google.scope.driveReadonly" },
  { id: "drive.file", group: "Drive", label: "plugins:google.scope.driveFile" },
  { id: "documents.readonly", group: "Docs", label: "plugins:google.scope.documentsReadonly" },
  { id: "documents", group: "Docs", label: "plugins:google.scope.documents" },
  {
    id: "spreadsheets.readonly",
    group: "Sheets",
    label: "plugins:google.scope.spreadsheetsReadonly",
  },
  { id: "spreadsheets", group: "Sheets", label: "plugins:google.scope.spreadsheets" },
  {
    id: "webmasters.readonly",
    group: "Search Console",
    label: "plugins:google.scope.webmastersReadonly",
  },
  { id: "analytics.readonly", group: "Analytics", label: "plugins:google.scope.analyticsReadonly" },
  { id: "adwords", group: "Google Ads", label: "plugins:google.scope.adwords" },
] as const satisfies readonly { id: string; label: string; group: Group }[];
const REASON_KEY = {
  ACCESS_DENIED: "plugins:google.declined",
  INVALID_STATE: "plugins:general.linkExpired",
  STATE_EXPIRED: "plugins:general.signInTooLong",
  EXCHANGE_FAILED: "plugins:google.rejected",
  NO_REFRESH_TOKEN: "plugins:google.noRefreshToken",
  NO_EMAIL: "plugins:google.noEmail",
  TOO_MANY_ACCOUNTS: "plugins:google.tooMany",
  NOT_CONFIGURED: "plugins:google.notConfigured",
  PASTE_INVALID: "plugins:google.pasteInvalid",
} as const;
type NoticeKey =
  | (typeof REASON_KEY)[keyof typeof REASON_KEY]
  | "plugins:google.connected"
  | "plugins:google.failed"
  | "plugins:google.finishInTab"
  | "plugins:google.saved";

/** One connected Google account, as the server reports it (never tokens). */
type GoogleAccountInfo = {
  email: string;
  state: "connected" | "needs-auth";
  scopes: string[];
  allowSend: boolean;
};
/** A connection from before accounts existed has no known email; the server calls it "unknown". */
const nameOf = (email: string) =>
  email === "unknown" ? translate("plugins:google.yourAccount") : email;

function EnableApi({ name, api }: { name: string; api: string }) {
  const { t } = useTranslation(["plugins"]);
  return (
    <a
      href={`https://console.cloud.google.com/apis/library/${api}`}
      target="_blank"
      rel="noopener noreferrer"
      className="block text-xs text-muted-foreground underline"
    >
      {t("google.enableApi", { name })}
    </a>
  );
}

/** The permission checkboxes, grouped by Google service. Owns no state. */
function Permissions({
  scopes,
  allowSend,
  onScopes,
  onAllowSend,
}: {
  scopes: Set<string>;
  allowSend: boolean;
  onScopes: (s: Set<string>) => void;
  onAllowSend: (on: boolean) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const toggle = (id: string, on: boolean) => {
    const n = new Set(scopes);
    if (on) n.add(id);
    else n.delete(id);
    onScopes(n);
    if (id === "gmail.send" && !on) onAllowSend(false);
  };
  return (
    <>
      <p className="text-xs text-muted-foreground">{t("google.apiNote")}</p>
      <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {GROUP_NAMES.map((g) => {
          const G = GROUPS[g];
          const name = groupName(g);
          const second = SECOND_API[g];
          return (
            <fieldset key={g} className="min-w-0 space-y-2.5 rounded-lg border bg-muted/20 p-3">
              <legend className="sr-only">{name}</legend>
              <div className="flex items-center gap-2" aria-hidden>
                <G.icon className={`size-4 shrink-0 ${G.color}`} />
                <div className="min-w-0">
                  <p className="text-xs font-medium leading-none">{name}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">{t(G.hint)}</p>
                </div>
              </div>
              {SCOPES.filter((s) => s.group === g).map((s) => (
                <Check key={s.id} checked={scopes.has(s.id)} onChange={(on) => toggle(s.id, on)}>
                  {t(s.label)}
                </Check>
              ))}
              <EnableApi name={name} api={G.api} />
              {second && <EnableApi {...second} />}
            </fieldset>
          );
        })}
      </div>
      <Check checked={allowSend} disabled={!scopes.has("gmail.send")} onChange={onAllowSend}>
        {t("google.allowSend")}
      </Check>
    </>
  );
}

/** One account: its email, what it may do, and its own permissions and disconnect. */
function AccountCard({
  account,
  busy,
  onUpdate,
  onDisconnect,
}: {
  account: GoogleAccountInfo;
  busy: boolean;
  onUpdate: (email: string, scopes: Set<string>, allowSend: boolean) => void;
  onDisconnect: (email: string) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const [scopes, setScopes] = useState(new Set(account.scopes));
  const [allowSend, setAllowSend] = useState(account.allowSend);
  useEffect(() => {
    setScopes(new Set(account.scopes));
    setAllowSend(account.allowSend);
  }, [account.scopes.join(" "), account.allowSend]);
  const ok = account.state === "connected";
  const services = GROUP_NAMES.filter((g) =>
    SCOPES.some((s) => s.group === g && account.scopes.includes(s.id)),
  );
  const missing = GROUP_NAMES.filter((g) => !services.includes(g));
  return (
    <section
      className="space-y-2 rounded-lg border p-3"
      aria-label={t("google.accountRegion", { name: nameOf(account.email) })}
    >
      <div className="flex flex-wrap items-center gap-2">
        {ok ? (
          <CheckCircleIcon aria-hidden className="size-4 shrink-0 text-primary" />
        ) : (
          <WarningIcon aria-hidden className="size-4 shrink-0 text-destructive" />
        )}
        <strong className="min-w-0 break-all text-sm">{nameOf(account.email)}</strong>
        <span className="text-xs text-muted-foreground">
          {ok
            ? services.map(groupName).join(", ") || t("general.noPermissions")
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
      </div>
      {ok && missing.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("google.notAllowed", { names: missing.map(groupName).join(", ") })}
        </p>
      )}
      <AdvancedSection
        title={ok ? t("google.changePermissions") : t("google.choosePermissions")}
        defaultOpen={false}
      >
        <div className="space-y-3">
          <Permissions
            scopes={scopes}
            allowSend={allowSend}
            onScopes={setScopes}
            onAllowSend={setAllowSend}
          />
          <Button
            size="sm"
            onClick={() => onUpdate(account.email, scopes, allowSend)}
            loading={busy}
            disabled={busy || (!ok && scopes.size === 0)}
          >
            {ok ? (
              <>
                <ShieldCheckIcon aria-hidden className="size-4" />
                {t("general.updatePermissions")}
              </>
            ) : (
              <>
                <GoogleLogo className="size-4" />
                {t("google.reconnect")}
              </>
            )}
          </Button>
        </div>
      </AdvancedSection>
    </section>
  );
}

/**
 * Studio > Plugins > Google: the connected Google accounts (each with its own permissions), and a picker to add another one.
 * Sign-in goes through Google's consent screen; tokens never reach the browser.
 */
/** Google "Desktop app" clients redirect to a loopback address that cannot load: the user copies that address and pastes it here. */
function GooglePasteStep({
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
      aria-label={t("google.finishRegion")}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(address);
      }}
    >
      <p className="text-xs text-muted-foreground">{t("google.pasteHelp")}</p>
      <Input
        name="address"
        type="url"
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        // Not translated: what the address to paste looks like.
        placeholder="http://127.0.0.1:53682/?state=…&code=…"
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

export function GoogleConnect({
  probe,
  onChanged,
  onError,
  initialScopes,
  newTab = false,
}: {
  probe?: PluginTest;
  onChanged: () => void;
  onError: (m: string) => void;
  /** Permissions ticked before the account is connected (the chat setup card passes the ones the bot needs). */
  initialScopes?: string[];
  /** Open Google's consent screen in a new tab, so the page that asked (a chat) stays where it is. */
  newTab?: boolean;
}) {
  const { t } = useTranslation(["plugins"]);
  const pluginsApi = usePluginApi();
  const info = probe?.status.info as
    | { accounts?: GoogleAccountInfo[]; signIn?: { completion?: string } }
    | undefined;
  const accounts = info?.accounts ?? [];
  const [scopes, setScopes] = useState<Set<string>>(new Set(initialScopes));
  const [allowSend, setAllowSend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice<NoticeKey>>();
  // The server knows a Desktop sign-in is waiting (`signIn`), so the paste step survives a reload, Back and a second tab. `dismissed` hides it
  // until the next Connect.
  const [step, setStep] = useState<"idle" | "paste" | "dismissed">("idle");
  const pasting =
    step === "paste" || (step !== "dismissed" && info?.signIn?.completion === "paste");
  useEffect(() => {
    // The listener on the server may finish the sign-in while this page waits: look again until it does.
    if (!pasting) return;
    const timer = setInterval(onChanged, 3000);
    return () => clearInterval(timer);
  }, [pasting, onChanged]);
  useEffect(() => {
    // result of the redirect from the server callback: only a flag, never a token
    const q = new URLSearchParams(window.location.search);
    if (q.get("plugin") !== "google") return;
    const ok = q.get("status") === "ok";
    const reason = q.get("reason");
    setNotice(
      ok
        ? { tone: "success", key: "plugins:google.connected" }
        : { tone: "info", key: reasonKey(REASON_KEY, reason) ?? "plugins:google.failed" },
    );
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  /** Starts Google's consent for a new account, or for `account` when it is given. */
  async function connect(picked: Set<string>, send: boolean, account?: string) {
    setBusy(true);
    setNotice(undefined);
    try {
      const r = await pluginsApi.connect("google", {
        scopes: [...picked],
        allowSend: send,
        ...(account && { account }),
      });
      if (r.authorizeUrl) {
        if (r.data?.completion === "paste") {
          // The redirect cannot load, so the page always stays: the sign-in opens in a tab (the system browser in the desktop app).
          window.open(r.authorizeUrl, "_blank", "noopener,noreferrer");
          setStep("paste");
          setNotice(undefined);
        } else if (newTab) {
          window.open(r.authorizeUrl, "_blank", "noopener,noreferrer");
          setNotice({ tone: "info", key: "plugins:google.finishInTab" });
        } else window.location.assign(r.authorizeUrl);
        return;
      }
      setNotice({ tone: "info", key: "plugins:google.saved" });
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function complete(address: string) {
    setBusy(true);
    try {
      await pluginsApi.complete("google", address);
      setStep("idle");
      setNotice({ tone: "success", key: "plugins:google.connected" });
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
      await pluginsApi.disconnect("google", { account });
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const picker = (
    <div className="space-y-3">
      <Permissions
        scopes={scopes}
        allowSend={allowSend}
        onScopes={setScopes}
        onAllowSend={setAllowSend}
      />
      <Button
        size="sm"
        onClick={() => void connect(scopes, allowSend)}
        loading={busy}
        disabled={busy || scopes.size === 0}
      >
        <GoogleLogo className="size-4" />
        {accounts.length ? t("general.connectAnother") : t("google.connectWith")}
      </Button>
    </div>
  );
  return (
    <div className="mt-3 space-y-3 border-t pt-3 text-sm" aria-label={t("google.region")}>
      <p className="text-xs text-muted-foreground">
        {probe?.status.state === "error"
          ? probe.status.detail
          : accounts.length
            ? t("google.several")
            : t("google.notConnected")}
      </p>
      {notice && <Alert theme={notice.tone}>{"key" in notice ? t(notice.key) : notice.text}</Alert>}
      {pasting && (
        <GooglePasteStep
          busy={busy}
          onSubmit={(address) => void complete(address)}
          onCancel={() => setStep("dismissed")}
        />
      )}
      {accounts.map((a) => (
        <AccountCard
          key={a.email}
          account={a}
          busy={busy}
          onUpdate={(email, picked, send) => void connect(picked, send, email)}
          onDisconnect={(email) => void disconnect(email)}
        />
      ))}
      {accounts.length ? (
        <AdvancedSection title={t("google.addAnother")} defaultOpen={false}>
          {picker}
        </AdvancedSection>
      ) : (
        picker
      )}
    </div>
  );
}

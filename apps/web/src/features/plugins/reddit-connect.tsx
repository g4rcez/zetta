import {
  BookOpenIcon,
  CheckCircleIcon,
  PencilLineIcon,
  ShieldCheckIcon,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { Button, Input } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { Check } from "./google-connect";
import { reasonKey, type Notice } from "./notice";
import { usePluginApi, type PluginTest } from "./plugins-api";
import { Alert } from "@g4rcez/components/alert";

/** Reddit orange (brand "OrangeRed"). */
const ORANGE = "#FF4500";

/** Reddit mark: the Snoo head on the orange circle. */
export function RedditLogo({ className = "size-5" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={className}>
      <circle cx="12" cy="12" r="12" fill={ORANGE} />
      <circle cx="16.6" cy="6.3" r="1.25" fill="#fff" />
      <path
        d="M12.3 8.6 13 5.4l3.1.7"
        fill="none"
        stroke="#fff"
        strokeWidth=".8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="6.9" cy="11.2" r="1.5" fill="#fff" />
      <circle cx="17.1" cy="11.2" r="1.5" fill="#fff" />
      <ellipse cx="12" cy="13.6" rx="5.8" ry="4.2" fill="#fff" />
      <circle cx="9.7" cy="13" r=".95" fill={ORANGE} />
      <circle cx="14.3" cy="13" r=".95" fill={ORANGE} />
      <path
        d="M9.6 15.4c1.4.9 3.4.9 4.8 0"
        fill="none"
        stroke={ORANGE}
        strokeWidth=".7"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Mirrors the server's scope ids (plugins/reddit/oauth.ts). Nothing is requested until the user ticks it. */
const SCOPES = [
  { id: "read", group: "read", label: "plugins:reddit.scope.read" },
  { id: "history", group: "read", label: "plugins:reddit.scope.history" },
  { id: "mysubreddits", group: "read", label: "plugins:reddit.scope.mysubreddits" },
  { id: "privatemessages", group: "read", label: "plugins:reddit.scope.privatemessages" },
  { id: "submit", group: "act", label: "plugins:reddit.scope.submit" },
  { id: "vote", group: "act", label: "plugins:reddit.scope.vote" },
  { id: "edit", group: "act", label: "plugins:reddit.scope.edit" },
  { id: "save", group: "act", label: "plugins:reddit.scope.save" },
  { id: "subscribe", group: "act", label: "plugins:reddit.scope.subscribe" },
] as const satisfies readonly { id: string; label: string; group: "read" | "act" }[];
const GROUPS = {
  read: { icon: BookOpenIcon, name: "plugins:reddit.group.read", hint: "plugins:reddit.hint.read" },
  act: { icon: PencilLineIcon, name: "plugins:reddit.group.act", hint: "plugins:reddit.hint.act" },
} as const satisfies Record<"read" | "act", { icon: PhosphorIcon; name: string; hint: string }>;
const WRITE = new Set(["submit", "vote", "edit", "save", "subscribe", "privatemessages"]);
const REASON_KEY = {
  ACCESS_DENIED: "plugins:reddit.declined",
  INVALID_STATE: "plugins:general.linkExpired",
  STATE_EXPIRED: "plugins:general.signInTooLong",
  EXCHANGE_FAILED: "plugins:reddit.rejected",
  NO_REFRESH_TOKEN: "plugins:reddit.noRefreshToken",
  NOT_CONFIGURED: "plugins:reddit.notConfigured",
  REDDIT_ERROR: "plugins:reddit.refused",
} as const;
type NoticeKey =
  | (typeof REASON_KEY)[keyof typeof REASON_KEY]
  | "plugins:reddit.connected"
  | "plugins:reddit.failed"
  | "plugins:reddit.saved";

type Info = {
  username?: string | null;
  scopes?: string[];
  allowNsfw?: boolean;
  allowWrite?: boolean;
  subreddits?: string;
  over18?: boolean;
};

/** Studio > Plugins > Reddit: choose permissions and switches, connect through Reddit's consent page, see the account, disconnect. Tokens never reach the browser. */
export function RedditConnect({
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
  const info = probe?.status.info as Info | undefined;
  const connected = probe?.status.state === "connected";
  const [scopes, setScopes] = useState<Set<string>>(new Set());
  const [allowNsfw, setAllowNsfw] = useState(false);
  const [allowWrite, setAllowWrite] = useState(false);
  const [subreddits, setSubreddits] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice<NoticeKey>>();
  useEffect(() => {
    if (!info?.scopes) return;
    setScopes(new Set(info.scopes));
    setAllowNsfw(Boolean(info.allowNsfw));
    setAllowWrite(Boolean(info.allowWrite));
    setSubreddits(info.subreddits ?? "");
  }, [info?.scopes?.join(" "), info?.allowNsfw, info?.allowWrite, info?.subreddits]);
  useEffect(() => {
    // result of the redirect from the server callback: only a flag, never a token
    const q = new URLSearchParams(window.location.search);
    if (q.get("plugin") !== "reddit") return;
    const ok = q.get("status") === "ok";
    const reason = q.get("reason");
    setNotice(
      ok
        ? { tone: "success", key: "plugins:reddit.connected" }
        : { tone: "info", key: reasonKey(REASON_KEY, reason) ?? "plugins:reddit.failed" },
    );
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const canWrite = [...scopes].some((s) => WRITE.has(s));
  const toggle = (id: string, on: boolean) =>
    setScopes((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      if (![...n].some((x) => WRITE.has(x))) setAllowWrite(false);
      return n;
    });
  async function connect() {
    setBusy(true);
    setNotice(undefined);
    try {
      const r = await pluginsApi.connect("reddit", {
        scopes: [...scopes],
        allowNsfw,
        allowWrite,
        subreddits,
      });
      if (r.authorizeUrl) {
        window.location.assign(r.authorizeUrl);
        return;
      }
      setNotice(
        r.message
          ? { tone: "info", text: r.message }
          : { tone: "info", key: "plugins:reddit.saved" },
      );
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function disconnect() {
    setBusy(true);
    try {
      await pluginsApi.disconnect("reddit");
      setScopes(new Set());
      setAllowNsfw(false);
      setAllowWrite(false);
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 space-y-3 border-t pt-3 text-sm" aria-label={t("reddit.region")}>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {connected ? (
          <>
            <CheckCircleIcon aria-hidden className="size-4 text-primary" />
            <Trans
              t={t}
              i18nKey="reddit.connectedAs"
              values={{
                account: info?.username ? `u/${info.username}` : t("reddit.yourAccount"),
              }}
              components={{ account: <strong className="text-foreground" /> }}
            />
          </>
        ) : probe?.status.state === "error" ? (
          probe.status.detail
        ) : (
          t("reddit.notConnected")
        )}
      </p>
      {notice && <Alert theme={notice.tone}>{"key" in notice ? t(notice.key) : notice.text}</Alert>}
      <div className="grid items-start gap-3 sm:grid-cols-2">
        {(["read", "act"] as const).map((g) => {
          const G = GROUPS[g];
          return (
            <fieldset key={g} className="min-w-0 space-y-2.5 rounded-lg border bg-muted/20 p-3">
              <legend className="sr-only">{t(G.name)}</legend>
              <div className="flex items-center gap-2" aria-hidden>
                <G.icon className="size-4 shrink-0" style={{ color: ORANGE }} />
                <div className="min-w-0">
                  <p className="text-xs font-medium leading-none">{t(G.name)}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">{t(G.hint)}</p>
                </div>
              </div>
              {SCOPES.filter((s) => s.group === g).map((s) => (
                <Check key={s.id} checked={scopes.has(s.id)} onChange={(on) => toggle(s.id, on)}>
                  {t(s.label)}
                </Check>
              ))}
            </fieldset>
          );
        })}
      </div>
      <div className="space-y-2">
        <Check checked={allowNsfw} onChange={setAllowNsfw}>
          {t("reddit.allowNsfw")}
        </Check>
        {allowNsfw && connected && info?.over18 === false && (
          <Alert theme="warn">{t("reddit.over18")}</Alert>
        )}
        <Check checked={allowWrite} disabled={!canWrite} onChange={setAllowWrite}>
          {t("reddit.allowWrite")}
        </Check>
        {allowWrite && (
          <Input
            title={t("reddit.subreddits")}
            value={subreddits}
            onChange={(e) => setSubreddits(e.target.value)}
            // Not translated: names of subreddits.
            placeholder="test, typescript"
            info={t("reddit.subredditsHelp")}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => void connect()}
          loading={busy}
          disabled={busy || (scopes.size === 0 && !connected)}
        >
          {connected ? (
            <>
              <ShieldCheckIcon aria-hidden className="size-4" />
              {t("general.updatePermissions")}
            </>
          ) : (
            <>
              <RedditLogo className="size-4" />
              {t("reddit.connectWith")}
            </>
          )}
        </Button>
        {connected && (
          <Button size="sm" variant="outline" onClick={() => void disconnect()} disabled={busy}>
            {t("general.disconnect")}
          </Button>
        )}
      </div>
    </div>
  );
}

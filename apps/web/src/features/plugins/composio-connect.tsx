import { CheckCircleIcon, MagnifyingGlassIcon, PlusIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { Check } from "./google-connect";
import { reasonKey, type Notice } from "./notice";
import { usePluginApi, type PluginTest } from "./plugins-api";
import { Alert } from "@g4rcez/components/alert";

const REASON_KEY = {
  ACCESS_DENIED: "plugins:composio.accessDenied",
  INVALID_STATE: "plugins:general.linkExpired",
  STATE_EXPIRED: "plugins:general.signInTooLong",
  EXCHANGE_FAILED: "plugins:composio.exchangeFailed",
} as const;
type NoticeKey =
  | (typeof REASON_KEY)[keyof typeof REASON_KEY]
  | "plugins:composio.accountConnected"
  | "plugins:composio.accountFailed"
  | "plugins:composio.saved";

type Toolkit = { slug: string; name: string };
type Info = { toolkits?: (Toolkit & { connected: boolean })[]; allowWrite?: boolean };

/** Studio > Plugins > Composio: choose the toolkits bots may use, sign in to each through Composio's page, switch actions on. The API key never reaches the browser. */
export function ComposioConnect({
  probe,
  onChanged,
  onError,
}: {
  probe?: PluginTest;
  onChanged: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const pluginsApi = usePluginApi();
  const info = probe?.status.info as Info | undefined;
  const saved = info?.toolkits ?? [];
  const [allowed, setAllowed] = useState<Toolkit[]>([]);
  const [allowWrite, setAllowWrite] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Toolkit[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice<NoticeKey>>();
  const savedKey = saved.map((x) => x.slug).join(",");
  useEffect(() => {
    setAllowed(saved.map(({ slug, name }) => ({ slug, name })));
    setAllowWrite(Boolean(info?.allowWrite));
  }, [savedKey, info?.allowWrite]);
  useEffect(() => {
    // result of the redirect from the server callback: only a flag, never a token
    const q = new URLSearchParams(window.location.search);
    if (q.get("plugin") !== "composio") return;
    const reason = q.get("reason");
    setNotice(
      q.get("status") === "ok"
        ? { tone: "success", key: "plugins:composio.accountConnected" }
        : { tone: "info", key: reasonKey(REASON_KEY, reason) ?? "plugins:composio.accountFailed" },
    );
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const dirty =
    allowed.map((x) => x.slug).join(",") !== savedKey || allowWrite !== Boolean(info?.allowWrite);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setNotice(undefined);
    try {
      await work();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const search = () =>
    run(async () => {
      const r = await pluginsApi.connect("composio", { action: "search", query });
      setFound((r.data?.toolkits as Toolkit[] | undefined) ?? []);
    });
  const save = () =>
    run(async () => {
      const r = await pluginsApi.connect("composio", {
        action: "save",
        toolkits: allowed.map((x) => x.slug),
        allowWrite,
      });
      setNotice(
        r.message
          ? { tone: "info", text: r.message }
          : { tone: "info", key: "plugins:composio.saved" },
      );
      onChanged();
    });
  const link = (toolkit: string) =>
    run(async () => {
      const r = await pluginsApi.connect("composio", { action: "link", toolkit });
      if (r.authorizeUrl) window.location.assign(r.authorizeUrl);
    });
  const unlink = (toolkit: string) =>
    run(async () => {
      await pluginsApi.connect("composio", { action: "unlink", toolkit });
      onChanged();
    });
  const disconnect = () =>
    run(async () => {
      await pluginsApi.disconnect("composio");
      onChanged();
    });
  const state = (slug: string) => saved.find((x) => x.slug === slug);
  const connectedCount = saved.filter((x) => x.connected).length;
  return (
    <div className="mt-3 space-y-3 border-t pt-3 text-sm" aria-label={t("composio.region")}>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {probe?.status.state === "error" ? (
          probe.status.detail
        ) : saved.length ? (
          <>
            <CheckCircleIcon aria-hidden className="size-4 text-primary" />
            {t("composio.connectedCount", { connected: connectedCount, count: saved.length })}
          </>
        ) : (
          t("composio.noneAllowed")
        )}
      </p>
      {notice && <Alert theme={notice.tone}>{"key" in notice ? t(notice.key) : notice.text}</Alert>}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <div className="min-w-0 flex-1">
          <Input
            title={t("composio.find")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // Not translated: toolkit ids, as Composio names them.
            placeholder="github, slack, gmail"
          />
        </div>
        <Button size="sm" type="submit" variant="outline" loading={busy} disabled={busy}>
          <MagnifyingGlassIcon aria-hidden className="size-4" />
          {t("general.search")}
        </Button>
      </form>
      {found.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={t("composio.results")}>
          {found.map((toolkit) => {
            const on = allowed.some((a) => a.slug === toolkit.slug);
            return (
              <li key={toolkit.slug}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={on}
                  onClick={() => setAllowed((a) => [...a, toolkit])}
                >
                  <PlusIcon aria-hidden className="size-3.5" />
                  {toolkit.name}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {allowed.length > 0 && (
        <ul className="space-y-1.5" aria-label={t("composio.allowed")}>
          {allowed.map((toolkit) => {
            const s = state(toolkit.slug);
            return (
              <li
                key={toolkit.slug}
                className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/20 px-3 py-2"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{toolkit.name}</span>
                {s ? (
                  s.connected ? (
                    <>
                      <span className="text-xs text-primary">{t("status.connected")}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void unlink(toolkit.slug)}
                        disabled={busy}
                      >
                        {t("general.disconnect")}
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" onClick={() => void link(toolkit.slug)} disabled={busy}>
                      {t("general.connect")}
                    </Button>
                  )
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {t("composio.saveToConnect")}
                  </span>
                )}
                {/* No hint: it shows the text Remove. */}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("composio.removeToolkit", { name: toolkit.name })}
                  onClick={() => setAllowed((a) => a.filter((x) => x.slug !== toolkit.slug))}
                  disabled={busy}
                >
                  {t("common:remove")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <Check checked={allowWrite} disabled={allowed.length === 0} onChange={setAllowWrite}>
        {t("composio.allowWrite")}
      </Check>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void save()} loading={busy} disabled={busy || !dirty}>
          {t("common:save")}
        </Button>
        {saved.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => void disconnect()} disabled={busy}>
            {t("composio.reset")}
          </Button>
        )}
      </div>
    </div>
  );
}

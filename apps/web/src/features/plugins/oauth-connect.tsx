import { Alert } from "@g4rcez/components/alert";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { usePluginApi, type PluginTest } from "./plugins-api";

/** Plugins with their own sign-in panel; every other OAuth plugin gets the generic one below. */
export const CUSTOM_OAUTH = new Set(["google", "microsoft", "reddit", "composio"]);

/**
 * Connect / Disconnect for a plugin that signs in with OAuth through the shared server flow (integrations/plugins/oauth2.ts): the
 * client id and secret are the plugin's settings above, Connect opens the service's consent page, and it comes back here. With `setup`
 * "sign-in" (an MCP server Zetta registers itself with, integrations/plugins/mcp-oauth.ts) there is nothing to fill in first.
 */
export function OAuthConnect({
  pluginId,
  name,
  setup = "keys",
  probe,
  onChanged,
  onError,
}: {
  pluginId: string;
  name: string;
  setup?: "keys" | "sign-in";
  probe?: PluginTest | undefined;
  onChanged: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  const pluginsApi = usePluginApi();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // The result of the redirect from the server callback: only a flag, never a token. Success shows as "connected".
    const q = new URLSearchParams(window.location.search);
    if (q.get("plugin") === pluginId) setFailed(q.get("status") === "error");
  }, [pluginId]);
  const connected = probe?.status.state === "connected";
  // A pasted key works, and the sign-in may take its place.
  const byKey = connected && (probe?.status.info as { via?: unknown } | undefined)?.via === "key";
  const account = (probe?.status.info as { account?: unknown } | undefined)?.account;
  async function connect() {
    setBusy(true);
    try {
      const r = await pluginsApi.connect(pluginId, {});
      if (r.authorizeUrl) {
        window.location.assign(r.authorizeUrl);
        return;
      }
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
      await pluginsApi.disconnect(pluginId);
      onChanged();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {failed && (!connected || byKey) && (
        <Alert theme="danger" className="w-full">
          {t("oauth.failed", { name })}
        </Alert>
      )}
      {setup === "sign-in" && (
        <p className="w-full text-xs text-muted-foreground">{t("oauth.toolsRun")}</p>
      )}
      <span className="text-muted-foreground">
        {!connected
          ? t(setup === "sign-in" ? "oauth.signIn" : "oauth.notConnected", { name })
          : typeof account === "string" && account
            ? t("oauth.connectedAs", { account })
            : t(byKey ? "oauth.connectedKey" : "oauth.connected")}
      </span>
      {connected && !byKey ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void disconnect()}>
          {t("general.disconnect")}
        </Button>
      ) : (
        <Button size="sm" disabled={busy} onClick={() => void connect()}>
          {t("oauth.connectName", { name })}
        </Button>
      )}
    </div>
  );
}

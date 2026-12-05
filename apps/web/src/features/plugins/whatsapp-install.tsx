import { useState, type FormEvent } from "react";
import { Alert } from "@g4rcez/components/alert";

import { AdvancedSection } from "@/components/advanced-section";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { Panel } from "../shared/ui";
import { BotChoice } from "./bot-choice";
import { usePluginApi, type PluginMeta } from "./plugins-api";

type SendMode = "read" | "send";
const MODES = [
  { id: "read", title: "plugins:whatsapp.readOnly", body: "plugins:whatsapp.readOnlyBody" },
  { id: "send", title: "plugins:whatsapp.readSend", body: "plugins:whatsapp.readSendBody" },
] as const satisfies readonly { id: SendMode; title: string; body: string }[];
/** Placeholder only: when the field stays empty the server uses its own WAHA (the address and key the administrator saved in Studio > Plugins > WhatsApp, default the bundled container). */
const DEFAULT_URL = "http://127.0.0.1:3010";

/** Simple WhatsApp install: choose read-only or send, then scan the QR code. The WAHA server details stay behind "Advanced". */
export function WhatsappInstall({
  meta,
  onClose,
  onInstalled,
}: {
  meta: PluginMeta;
  onClose: () => void;
  /** The plugin is stored; the caller opens the QR pairing next. */
  onInstalled: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const pluginsApi = usePluginApi();
  const [mode, setMode] = useState<SendMode>("read");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (key: string) => String(f.get(key) ?? "").trim();
    const config = {
      baseUrl: text("baseUrl"),
      apiKey: text("apiKey"),
      session: text("session"),
      hookUrl: text("hookUrl"),
      timeFormat: text("timeFormat"),
      allowSend: mode === "send" ? "yes" : "no",
      sendAllowlist: mode === "send" ? text("sendAllowlist") : "",
    };
    setBusy(true);
    setLocal(undefined);
    try {
      await pluginsApi.install(meta.id, config, [...chosen]);
      onInstalled();
    } catch (x) {
      setLocal(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title={t("whatsapp.connect")}>
      <form
        onSubmit={(e) => void submit(e)}
        className="space-y-4"
        aria-label={t("whatsapp.connect")}
      >
        <p className="text-muted-foreground">{t("whatsapp.intro")}</p>
        <div
          role="radiogroup"
          aria-label={t("whatsapp.mayDo")}
          className="grid gap-2 sm:grid-cols-2"
        >
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              onClick={() => setMode(m.id)}
              className={`flex flex-col items-start gap-1 rounded-lg border p-3 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring ${mode === m.id ? "border-primary ring-1 ring-primary" : "hover:border-foreground/30"}`}
            >
              <span className="font-medium">{t(m.title)}</span>
              <span className="text-xs text-muted-foreground">{t(m.body)}</span>
            </button>
          ))}
        </div>
        <BotChoice meta={meta} legend={t("general.letBots")} chosen={chosen} onChange={setChosen} />
        <AdvancedSection title={t("whatsapp.advanced")}>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{t("whatsapp.advancedNote")}</p>
            <Input
              title={t("whatsapp.baseUrl")}
              name="baseUrl"
              type="url"
              placeholder={DEFAULT_URL}
              info={t("whatsapp.baseUrlHelp")}
              autoComplete="off"
            />
            <Input
              title={t("whatsapp.apiKey")}
              name="apiKey"
              type="password"
              placeholder={t("whatsapp.optional")}
              info={t("whatsapp.apiKeyHelp")}
              autoComplete="off"
            />
            <Input
              title={t("whatsapp.session")}
              name="session"
              // Not translated: the session name WAHA uses by default.
              placeholder="default"
            />
            <Input
              title={t("whatsapp.hookUrl")}
              name="hookUrl"
              type="url"
              // Not translated: an example address.
              placeholder="http://host.docker.internal:3000"
              info={t("whatsapp.hookUrlHelp")}
              autoComplete="off"
            />
            <Input
              title={t("whatsapp.timeFormat")}
              name="timeFormat"
              // Not translated: the value the field takes.
              placeholder="24h"
            />
            {mode === "send" && (
              <Input
                title={t("whatsapp.sendOnly")}
                name="sendAllowlist"
                // Not translated: example numbers and chat ids.
                placeholder="5511999999999, 1203630...@g.us"
                info={t("whatsapp.sendOnlyHelp")}
              />
            )}
          </div>
        </AdvancedSection>
        {local && <Alert theme="danger">{local}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t("common:cancel")}
          </Button>
          <Button type="submit" size="sm" loading={busy} disabled={busy}>
            {t("whatsapp.toQr")}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

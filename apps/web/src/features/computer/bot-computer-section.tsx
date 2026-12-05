import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Select } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { call, chatClient, errorMessage, type Bot, type ComputerMode } from "../chat/chat-client";

const MODES: ComputerMode[] = ["off", "browser", "desktop"];
const MODE_KEY = {
  off: "computer:mode.off",
  browser: "computer:mode.browser",
  desktop: "computer:mode.desktop",
} as const satisfies Record<ComputerMode, string>;
const HELP_KEY = {
  off: "computer:help.off",
  browser: "computer:help.browser",
  desktop: "computer:help.desktop",
} as const satisfies Record<ComputerMode, string>;

/** Owner-controlled "Computer use" capability of a bot (off by default). Mount it inside the bot settings. */
export function BotComputerSection({
  bot,
  onBotChange,
}: {
  bot: Bot;
  onBotChange?: (bot: Bot) => void;
}) {
  const { t } = useTranslation(["computer", "common"]);
  const [mode, setMode] = useState<ComputerMode>(bot.computerMode ?? "off");
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const version = useRef(bot.version);
  useEffect(() => {
    setMode(bot.computerMode ?? "off");
    version.current = bot.version;
  }, [bot.computerMode, bot.version]);
  // A failed read keeps the desktop option available, as before.
  const capabilities = useQuery({
    queryKey: ["computer", "capabilities"],
    queryFn: () => call<{ desktop: boolean }>("/api/computer/capabilities"),
  });
  const desktop = capabilities.data?.desktop ?? true;
  async function change(next: ComputerMode) {
    const previous = mode;
    setMode(next);
    setBusy(true);
    setStatus(undefined);
    try {
      const updated = await chatClient.updateBot(bot.id, version.current, { computerMode: next });
      version.current = updated.version;
      onBotChange?.(updated);
      setStatus(next === "off" ? t("turnedOff") : t("saved"));
    } catch (e) {
      setMode(previous);
      setStatus(errorMessage(e));
    }
    setBusy(false);
  }
  return (
    <section aria-label={t("use")} className="space-y-2">
      <Select
        title={t("use")}
        required={false}
        value={mode}
        disabled={busy || !bot.canEdit}
        onChange={(e) => void change(e.target.value as ComputerMode)}
        options={MODES.map((value) => ({
          value,
          label: t(MODE_KEY[value]),
          disabled: value === "desktop" && !desktop,
        }))}
      />
      <p className="text-xs text-muted-foreground">
        {t(HELP_KEY[mode])}
        {!desktop && mode !== "desktop" ? ` ${t("noDesktop")}` : ""}
        {!bot.canEdit ? ` ${t("common:ownerOnly")}` : ""}
      </p>
      <p role="status" className="text-xs empty:hidden">
        {status}
      </p>
    </section>
  );
}

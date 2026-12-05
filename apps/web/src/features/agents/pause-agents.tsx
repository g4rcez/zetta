import { PauseIcon } from "@phosphor-icons/react";
import { useCallback, useState } from "react";
import { toast } from "@/lib/notify";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { ApiError } from "../chat/chat-client";
import { useAgentsState, usePreferences } from "../preferences/preferences";

/**
 * "Pause everything" for the signed-in person. Pausing stops the turns running now and keeps anything new from starting (messages
 * answer "paused", routines and queued messages wait); resuming lets everything go on. The state lives on the account, so every
 * device shows it.
 */
export function useToggleAgents() {
  const { t } = useTranslation(["agents"]);
  const { setAgentsState } = usePreferences();
  const paused = useAgentsState() === "paused";
  const [busy, setBusy] = useState(false);
  const toggle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { stopped } = await setAgentsState(paused ? "running" : "paused");
      toast.success(
        paused ? t("resumed") : stopped ? t("pausedStopped", { count: stopped }) : t("paused"),
      );
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("changeError"));
    } finally {
      setBusy(false);
    }
  }, [busy, paused, setAgentsState, t]);
  return { paused, busy, toggle };
}

/** Shown above the page while the agents are paused, so nobody wonders why nothing answers. */
export function PausedBanner() {
  const { t } = useTranslation(["agents", "shell"]);
  const { paused, busy, toggle } = useToggleAgents();
  if (!paused) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-attention/10 px-4 py-2 text-sm"
    >
      <PauseIcon className="size-4 shrink-0 text-attention" weight="fill" aria-hidden="true" />
      <p className="min-w-0 flex-1">{t("banner")}</p>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void toggle()}>
        {t("shell:agents.resume")}
      </Button>
    </div>
  );
}

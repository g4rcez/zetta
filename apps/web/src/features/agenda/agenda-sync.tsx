import { Link } from "@tanstack/react-router";
import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Checkbox, Select } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";

import { errorMessage } from "../chat/chat-client";
import { pluginsApi } from "../plugins/plugins-api";
import { agendaApi, type AgendaSync } from "./agenda-api";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatTime } from "@/features/preferences/time-format";

type Google = "loading" | "missing" | "no-calendar" | "read-only" | "ok";
/** Google accounts that can create events, as the Google plugin reports them. */
type Writer = { email: string };

const NO_WRITERS: Writer[] = [];
/**
 * What the Google plugin allows. Its own key (not under "agenda"): the check calls Google, so an Agenda reload must not repeat it.
 */
export const googleStatus = queryOptions({
  queryKey: ["agenda-google-status"],
  staleTime: 5 * 60_000,
  refetchOnWindowFocus: false,
  queryFn: async (): Promise<{ google: Google; writers: Writer[] }> => {
    const installed = await pluginsApi.installed().catch(() => []);
    if (!installed.some((p) => p.id === "google")) return { google: "missing", writers: [] };
    const tested = await pluginsApi.test("google").catch(() => undefined);
    if (tested?.status.state !== "connected") return { google: "missing", writers: [] };
    const scopes = (tested.status.info?.scopes ?? []) as string[];
    const accounts = (tested.status.info?.accounts ?? []) as {
      email: string;
      state: string;
      scopes: string[];
    }[];
    const writers = accounts.filter(
      (a) => a.state === "connected" && a.scopes.includes("calendar.events"),
    );
    const google: Google = scopes.includes("calendar.events")
      ? "ok"
      : scopes.includes("calendar.events.readonly")
        ? "read-only"
        : "no-calendar";
    return { google, writers };
  },
});

/** Google Calendar sync settings for the Agenda. Connecting Google itself stays in Studio > Plugins. */
export function AgendaSyncPanel({
  sync,
  onSync,
  onSynced,
  onError,
}: {
  sync: AgendaSync | undefined;
  onSync: (s: AgendaSync) => void;
  onSynced: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["agenda"]);
  const tf = useTimeFormat();
  const [busy, setBusy] = useState(false);
  const status = useQuery(googleStatus);
  const google: Google = status.data?.google ?? (status.isError ? "missing" : "loading");
  const writers = status.data?.writers ?? NO_WRITERS;

  const set = async (v: Partial<Pick<AgendaSync, "enabled" | "pushByDefault" | "pushAccount">>) => {
    setBusy(true);
    try {
      onSync(await agendaApi.setSync(v));
      if (v.enabled) onSynced();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const now = async () => {
    setBusy(true);
    try {
      const r = await agendaApi.syncNow();
      onSync(r.sync);
      if (!r.result.ok && r.result.error) onError(r.result.error);
      onSynced();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (google === "loading" || !sync)
    return <p className="text-xs text-muted-foreground">{t("sync.checking")}</p>;
  if (google === "missing" || google === "no-calendar")
    return (
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey={google === "missing" ? "sync.connect" : "sync.giveAccess"}
          components={{
            google: (
              <Link to="/plugins/$pluginId" params={{ pluginId: "google" }} className="underline" />
            ),
          }}
        />
      </p>
    );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <Checkbox
        checked={sync.enabled}
        disabled={busy}
        onChange={(e) => void set({ enabled: e.target.checked })}
      >
        {t("sync.keep")}
      </Checkbox>
      {sync.enabled && google === "ok" && (
        <Checkbox
          checked={sync.pushByDefault}
          disabled={busy}
          onChange={(e) => void set({ pushByDefault: e.target.checked })}
        >
          {t("sync.pushNew")}
        </Checkbox>
      )}
      {sync.enabled && google === "ok" && writers.length > 1 && (
        <Select
          title={t("sync.pushAccount")}
          required={false}
          value={sync.pushAccount ?? ""}
          disabled={busy}
          onChange={(e) => void set({ pushAccount: e.target.value || null })}
          options={[
            { value: "", label: t("sync.firstWriter") },
            ...writers.map((w) => ({ value: w.email, label: w.email })),
          ]}
        />
      )}
      {sync.enabled && (
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void now()}>
          <ArrowsClockwiseIcon
            className={`size-4 ${busy ? "animate-spin" : ""}`}
            aria-hidden="true"
          />{" "}
          {t("sync.now")}
        </Button>
      )}
      {sync.enabled && (
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {google === "read-only" ? `${t("sync.readOnly")} ` : ""}
          {sync.lastError ? (
            <span className="text-destructive">{sync.lastError}</span>
          ) : sync.lastSyncedAt ? (
            t("sync.synced", { time: formatTime(sync.lastSyncedAt, tf) })
          ) : (
            t("sync.never")
          )}
        </span>
      )}
    </div>
  );
}

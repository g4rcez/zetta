import { Alert } from "@g4rcez/components/alert";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { DEFAULT_PUSH_MODE, PUSH_MODES, type PushMode } from "@zetta/core/push";

import { Button, Radiobox } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { relativeTime } from "../shared/relative-time";
import { describeDevice } from "./device";
import { usePreferences } from "./preferences";
import {
  deviceState,
  pushApi,
  subscribeThisDevice,
  unsubscribeThisDevice,
  type PushDevice,
  type PushDeviceState,
} from "./push";
import { Section } from "./section";

const MODE_KEY = {
  all: "notifications.mode.all",
  mentions_and_approvals: "notifications.mode.decisions",
  off: "notifications.mode.off",
} as const satisfies Record<PushMode, string>;
const MODE_HELP_KEY = {
  all: "notifications.mode.allHelp",
  mentions_and_approvals: "notifications.mode.decisionsHelp",
  off: "notifications.mode.offHelp",
} as const satisfies Record<PushMode, string>;
const STATE_KEY = {
  unsupported: "notifications.device.unsupported",
  "no-worker": "notifications.device.noWorker",
  denied: "notifications.device.denied",
  off: "notifications.device.off",
  on: "notifications.device.on",
} as const satisfies Record<PushDeviceState, string>;

const PUSH_QUERY = ["push"] as const;

/** One device that gets pushes, with a button to stop them there. */
function DeviceRow({ device, onRemove }: { device: PushDevice; onRemove: (id: string) => void }) {
  const { t } = useTranslation(["preferences"]);
  return (
    <li className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <p className="truncate text-sm">{describeDevice(device.userAgent || null)}</p>
        <p className="text-xs text-muted-foreground">
          {t("notifications.lastUsed", {
            time: relativeTime(new Date(device.lastUsedAt).toISOString()),
          })}
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={() => onRemove(device.id)}>
        {t("notifications.remove")}
      </Button>
    </li>
  );
}

/**
 * Pushes to a browser or app that is closed: which items may wake the person (saved on the account), this device on or off, a test push,
 * and the other devices that get them. Only the items that need the person now are pushed.
 */
export function NotificationsSection() {
  const { t } = useTranslation(["preferences"]);
  const { preferences, set } = usePreferences();
  const mode = preferences.pushMode ?? DEFAULT_PUSH_MODE;
  const queryClient = useQueryClient();
  const info = useQuery({ queryKey: PUSH_QUERY, queryFn: pushApi.info });
  const [state, setState] = useState<PushDeviceState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void deviceState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);

  const refresh = () => queryClient.invalidateQueries({ queryKey: PUSH_QUERY });
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch {
      toast.error(t("notifications.error"));
    } finally {
      setBusy(false);
      void refresh();
    }
  };
  const turnOn = () =>
    run(async () => {
      const key = info.data?.publicKey ?? (await pushApi.info()).publicKey;
      if (!key) throw new Error("NO_KEY");
      setState(await subscribeThisDevice(key));
    });
  const turnOff = () => run(async () => setState(await unsubscribeThisDevice()));
  const sendTest = () =>
    run(async () => {
      const r = await pushApi.test({
        title: t("notifications.testTitle"),
        body: t("notifications.testBody"),
      });
      if (r.waited) toast.info(t("notifications.testWait"));
      else if (r.sent > 0) toast.success(t("notifications.testSent", { count: r.sent }));
      else toast.error(t("notifications.testNone"));
    });
  const remove = (id: string) =>
    run(async () => {
      await pushApi.remove(id);
      setState(await deviceState());
    });

  const devices = info.data?.devices ?? [];
  const keyBroken = info.data?.keyState === "unavailable";
  return (
    <Section
      id="notifications"
      title={t("notifications.title")}
      description={t("notifications.description")}
    >
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("notifications.mode.legend")}</legend>
        <div className="space-y-3">
          {PUSH_MODES.map((m) => (
            <div key={m}>
              <Radiobox name="push-mode" checked={mode === m} onChange={() => set({ pushMode: m })}>
                {m === DEFAULT_PUSH_MODE
                  ? t("notifications.mode.default", { label: t(MODE_KEY[m]) })
                  : t(MODE_KEY[m])}
              </Radiobox>
              <p className="ml-7 text-xs text-muted-foreground">{t(MODE_HELP_KEY[m])}</p>
            </div>
          ))}
        </div>
      </fieldset>

      {info.isError ? <Alert theme="danger">{t("notifications.loadFailed")}</Alert> : null}

      <div className="space-y-2">
        <h3 className="text-sm font-medium">{t("notifications.device.title")}</h3>
        {keyBroken ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("notifications.keyUnavailable")}
          </p>
        ) : (
          state && (
            <p role="status" className="text-sm text-muted-foreground">
              {t(STATE_KEY[state])}
            </p>
          )
        )}
        <div className="flex flex-wrap gap-2">
          {state === "off" && !keyBroken && (
            <Button size="sm" disabled={busy} onClick={() => void turnOn()}>
              {t("notifications.turnOn")}
            </Button>
          )}
          {state === "on" && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void turnOff()}>
              {t("notifications.turnOff")}
            </Button>
          )}
          {devices.length > 0 && !keyBroken && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void sendTest()}>
              {t("notifications.test")}
            </Button>
          )}
        </div>
      </div>

      {devices.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{t("notifications.devices")}</h3>
          <ul className="divide-y">
            {devices.map((d) => (
              <DeviceRow key={d.id} device={d} onRemove={(id) => void remove(id)} />
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

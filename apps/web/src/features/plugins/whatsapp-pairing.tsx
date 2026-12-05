import { ZoomImage } from "@/components/zoom-image";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { pollEvery } from "@/lib/query-policy";
import { ApiError, errorMessage } from "../chat/chat-client";
import { usePluginApi, usePluginScope } from "./plugins-api";
import { Modal } from "../shared/ui";
import { Alert } from "@g4rcez/components/alert";
import { Step, Steps } from "@g4rcez/components/step";

type Phase = "checking" | "connected" | "scan" | "error";
const STEP_KEYS = [
  "plugins:pairing.step.reach",
  "plugins:pairing.step.key",
  "plugins:pairing.step.scan",
  "plugins:pairing.step.session",
] as const;

/** The step that failed and what to do about it, from the code the server answers (see `wahaRaw` in the WhatsApp plugin). */
function failure(e: unknown): { step: number; hint: string } {
  const code = e instanceof ApiError ? e.code : "";
  if (code === "AUTH")
    return {
      step: 1,
      hint: translate("plugins:pairing.refusedKey"),
    };
  if (code === "BLOCKED_URL")
    return {
      step: 0,
      hint: translate("plugins:pairing.blockedUrl"),
    };
  if (code === "BAD_URL") return { step: 0, hint: translate("plugins:pairing.badUrl") };
  return { step: 0, hint: translate("plugins:pairing.noAnswer") };
}

/** The library Steps: done steps are checked, the current one is active, and the one that failed shows the error mark. `step` is 0-based. */
function PairingSteps({ step, failed }: { step: number; failed: number | undefined }) {
  const { t } = useTranslation(["plugins"]);
  const current = Math.min(step, STEP_KEYS.length - 1) + 1;
  return (
    <Steps currentStep={current} steps={STEP_KEYS.length}>
      {STEP_KEYS.map((key, i) => (
        <Step
          key={key}
          step={i + 1}
          currentStep={current}
          title={t(key)}
          type="button"
          tabIndex={-1}
          status={
            step >= STEP_KEYS.length || i < step
              ? "complete"
              : i === failed
                ? "error"
                : i === step
                  ? "active"
                  : "inactive"
          }
        />
      ))}
    </Steps>
  );
}

/** Pairing step for the WhatsApp (WAHA) plugin: the server fetches the QR (the API key never reaches the browser) and returns it as a data URL. The dialog learns that the scan worked from the live channel (WAHA's session webhook), with a slow poll as the safety net. */
export function WhatsappPairing({
  onClose,
  onPaired,
}: {
  onClose: () => void;
  onPaired: () => void;
}) {
  const { t } = useTranslation(["plugins", "common"]);
  const pluginsApi = usePluginApi();
  const scope = usePluginScope();
  const [connected, setConnected] = useState(false);
  const done = useRef(false);

  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    setConnected(true);
    onPaired();
  }, [onPaired]);

  // Opening the session returns the QR code. WAHA rotates the code about every 20 seconds, so it is fetched again while a code shows.
  const pairing = useQuery({
    queryKey: ["whatsapp-pairing", scope, "session"],
    queryFn: () => pluginsApi.connect("whatsapp"),
    enabled: !connected,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (q.state.data?.qrDataUrl ? 18_000 : false),
  });
  const qr = connected ? undefined : pairing.data?.qrDataUrl;
  const message = pairing.data?.message;
  const error = pairing.error ? errorMessage(pairing.error) : undefined;
  const busy = pairing.isFetching;
  const phase: Phase = connected ? "connected" : pairing.error ? "error" : qr ? "scan" : "checking";
  useEffect(() => {
    if (pairing.data && !pairing.data.qrDataUrl) finish();
  }, [pairing.data, finish]);
  // Live status: stop once WAHA reports the session as working.
  const status = useQuery({
    queryKey: ["whatsapp-pairing", scope, "status"],
    queryFn: () => pluginsApi.test("whatsapp"),
    enabled: !connected && pairing.isSuccess,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    // WAHA calls Zetta when the session changes (`pushed`), and the live channel then refetches this: the poll is a safety net.
    // Without a webhook address nothing tells the page, so it keeps asking every 3 s.
    refetchInterval: (q) =>
      q.state.data?.status.state === "connected"
        ? false
        : pairing.data?.data?.pushed === true
          ? pollEvery(3000, 3000, true)
          : 3000,
  });
  const statusState = status.data?.status.state;
  useEffect(() => {
    if (statusState === "connected") finish();
  }, [statusState, finish]);

  const failed = pairing.error ? failure(pairing.error) : undefined;
  // WAHA answered and took the key as soon as a QR code (or a working session) comes back; the scan is the current step until then.
  const step = phase === "connected" ? 4 : phase === "scan" ? 2 : failed ? failed.step : 0;
  return (
    <Modal title={t("pairing.title")} onClose={onClose}>
      <div className="space-y-3">
        <p role="status" className="sr-only">
          {phase === "connected"
            ? t("pairing.allDone")
            : t("pairing.progress", {
                step: Math.min(step + 1, STEP_KEYS.length),
                total: STEP_KEYS.length,
                title: t(STEP_KEYS[Math.min(step, STEP_KEYS.length - 1)]!),
              })}
        </p>
        <PairingSteps step={step} failed={failed?.step} />
        {phase === "connected" ? (
          <Alert theme="success">{t("pairing.connected")}</Alert>
        ) : phase === "error" ? null : (
          <p className="text-muted-foreground">{t("pairing.howTo")}</p>
        )}
        {qr && (
          <ZoomImage
            src={qr}
            alt={t("pairing.qrAlt")}
            className="mx-auto size-64 rounded-md border bg-white p-2"
          />
        )}
        {phase === "checking" && (
          <p role="status" className="text-xs text-muted-foreground">
            {t("pairing.starting")}
          </p>
        )}
        {message && phase !== "connected" && (
          <p role="status" className="text-xs text-muted-foreground">
            {message}
          </p>
        )}
        {error && (
          <Alert theme="danger">
            <p>{error}</p>
            {failed && <p className="mt-1 text-xs">{failed.hint}</p>}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={onClose}>
            {phase === "connected" ? t("pairing.done") : t("common:close")}
          </Button>
          {phase !== "connected" && (
            <Button size="sm" loading={busy} disabled={busy} onClick={() => void pairing.refetch()}>
              {qr ? t("pairing.refresh") : error ? t("common:tryAgain") : t("pairing.show")}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

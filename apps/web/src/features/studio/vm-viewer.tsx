import { ActionHint } from "@/components/action-hint";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpIcon,
  CheckIcon,
  ArrowSquareOutIcon,
  HandIcon,
  MonitorIcon,
  XIcon,
} from "@phosphor-icons/react";
import { Button, Input, Select } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";

import { serverOrigin } from "@/lib/server-origin";
import { ApiError, call, errorMessage } from "../chat/chat-client";
import { PhoneConsole } from "./phone-viewer";
import { computerQueries } from "./studio-queries";

export type VmControl = { id: string; control: "agent" | "human"; epoch: number };
type Rfb = InstanceType<typeof import("@novnc/novnc").default>;

/** setxkbmap layouts the server accepts (KEYBOARD_LAYOUTS in apps/server/src/modules/computer/vm.ts). */
// Not translated: each layout is named in its own language.
const KEYBOARDS = [
  { value: "us", label: "English (US)" },
  { value: "us:intl", label: "English (US, international)" },
  // Not translated: each layout is named in its own language.
  { value: "gb", label: "English (UK)" },
  { value: "br", label: "Português (Brasil)" },
  { value: "pt", label: "Português (Portugal)" },
  // Not translated: each layout is named in its own language.
  { value: "es", label: "Español" },
  { value: "latam", label: "Español (Latinoamérica)" },
  { value: "de", label: "Deutsch" },
  // Not translated: each layout is named in its own language.
  { value: "fr", label: "Français" },
  { value: "it", label: "Italiano" },
];

/** Friendly wording for VM errors; NOT_FOUND on a screenshot just means the computer is stopped. */
export function vmError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "LIMIT") return translate("studio:vm.error.limit");
    if (e.code === "STALE_CONTROL") return translate("studio:vm.error.staleControl");
    if (e.code === "BLOCKED_URL") return translate("studio:vm.error.blockedUrl");
  }
  return errorMessage(e);
}

export const openVmWindow = (vmId: string) =>
  window.open(`/computer/${vmId}`, `zetta-computer-${vmId}`, "popup,width=1320,height=900");

/**
 * Live VNC console for one of the user's computers, shared with the bots: the real screen, mouse and keyboard (click into it to type).
 * The server hands out a one-time ticket and bridges the WebSocket to the VM's VNC server; the VNC password never reaches the browser.
 * Take over pauses the bots (for sign-ins); Hand back lets them continue. `botName` names who is waiting (from a chat card).
 */
function DesktopConsole({
  vmId,
  botName,
  onClose,
  popout = true,
}: {
  vmId: string;
  botName?: string;
  onClose?: () => void;
  popout?: boolean;
}) {
  const { t } = useTranslation(["studio", "common"]);
  const base = `/api/computer/vms/${vmId}`;
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<Rfb>(undefined);
  const [state, setState] = useState<"connecting" | "connected" | "disconnected" | "stopped">(
    "connecting",
  );
  const [attempt, setAttempt] = useState(0);
  const qc = useQueryClient();
  const vmsKey = computerQueries.vms().queryKey;
  // The control state decides what Take over sends, so a mount always reads it again.
  const { data: vms } = useQuery({ ...computerQueries.vms(), refetchOnMount: "always" });
  const info = vms?.find((x) => x.id === vmId);
  // A change made here is shown at once and kept in the cache the Studio list shares.
  const patchInfo = (change: Partial<NonNullable<typeof info>>) =>
    qc.setQueryData(computerQueries.vms().queryKey, (list) =>
      list?.map((x) => (x.id === vmId ? { ...x, ...change } : x)),
    );
  const [error, setError] = useState<string>();
  const control = info?.control ?? "agent";

  useEffect(() => {
    let cancelled = false;
    setState("connecting");
    (async () => {
      try {
        const [{ default: RFB }, { ticket }] = await Promise.all([
          import("@novnc/novnc"),
          call<{ ticket: string }>(`${base}/vnc-ticket`, "POST"),
        ]);
        if (cancelled || !screen.current) return;
        const url = new URL(`${base}/vnc`, serverOrigin());
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("ticket", ticket);
        const r = new RFB(screen.current, url.toString(), { shared: true });
        r.scaleViewport = true;
        r.resizeSession = false;
        r.focusOnClick = true;
        r.background = "transparent";
        r.addEventListener("connect", () => {
          setState("connected");
          setError(undefined);
          r.focus();
        });
        r.addEventListener("disconnect", () => {
          if (rfb.current === r) {
            rfb.current = undefined;
            setState("disconnected");
          }
        });
        r.addEventListener("securityfailure", () => setError(translate("studio:vm.refused")));
        rfb.current = r;
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === "NOT_FOUND") setState("stopped");
        else {
          setState("disconnected");
          setError(vmError(e));
        }
      }
    })();
    return () => {
      cancelled = true;
      const r = rfb.current;
      rfb.current = undefined;
      r?.disconnect();
    };
  }, [base, attempt]);

  const reconnect = useCallback(() => {
    setAttempt((n) => n + 1);
    void qc.invalidateQueries({ queryKey: vmsKey });
  }, [qc, vmsKey]);
  const toggle = () =>
    call<{ vm: VmControl }>(`${base}/takeover`, "POST", {
      human: control !== "human",
      expected: control,
    }).then(
      (r) => {
        patchInfo(r.vm);
        rfb.current?.focus();
      },
      (e) => setError(vmError(e)),
    );
  const start = () => call(`${base}/start`, "POST").then(reconnect, (e) => setError(vmError(e)));
  const keyboard = (layout: string) =>
    call<{ keyboard: string }>(`${base}/keyboard`, "POST", { layout }).then(
      (r) => {
        patchInfo({ keyboard: r.keyboard });
        rfb.current?.focus();
      },
      (e) => setError(vmError(e)),
    );
  const paste = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget,
      text = String(new FormData(form).get("text") ?? "");
    if (!text) return;
    // Typed into the focused window on the computer, so it lands where the cursor is (a terminal, a page, a sign-in field).
    void call(`${base}/paste`, "POST", { text }).then(
      () => {
        form.reset();
        rfb.current?.focus();
      },
      (err) => setError(vmError(err)),
    );
  };

  const title = info
    ? info.name === "Default"
      ? botName
        ? t("vm.botComputer", { name: botName })
        : t("vm.yourComputer")
      : info.name
    : t("vm.computer");
  const status =
    state === "stopped"
      ? t("vm.status.stopped")
      : state === "connecting"
        ? t("vm.status.connecting")
        : state === "disconnected"
          ? t("vm.status.disconnected")
          : control === "human"
            ? botName
              ? t("vm.status.botWaits", { name: botName })
              : t("vm.status.botsWait")
            : botName
              ? t("vm.status.botCanUse", { name: botName })
              : t("vm.status.botsCanUse");

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <header className="flex items-center gap-3">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full bg-success/15 text-success"
          aria-hidden="true"
        >
          <MonitorIcon className="size-5" />
        </span>
        <div className="min-w-0 mr-auto">
          <h2 className="truncate text-lg font-semibold leading-tight">{title}</h2>
          <p role="status" className="truncate text-sm text-muted-foreground">
            {status}
          </p>
        </div>
        {state === "disconnected" && (
          <Button size="sm" variant="outline" onClick={reconnect}>
            {t("vm.reconnect")}
          </Button>
        )}
        {state !== "stopped" && (
          <Button size="sm" onClick={() => void toggle()} aria-pressed={control === "human"}>
            {control === "human" ? (
              <>
                <CheckIcon aria-hidden="true" className="size-4" />
                {t("vm.handBack")}
              </>
            ) : (
              <>
                <HandIcon aria-hidden="true" className="size-4" />
                {t("vm.takeOver")}
              </>
            )}
          </Button>
        )}
        {popout && (
          <ActionHint label={t("vm.newWindow")}>
            <Button
              size="icon-sm"
              variant="ghost"

              aria-label={t("vm.newWindow")}
              onClick={() => {
                openVmWindow(vmId);
                onClose?.();
              }}
            >
              <ArrowSquareOutIcon className="size-4" />
            </Button>
          </ActionHint>
        )}
        {onClose && (
          <ActionHint label={t("common:close")}>
            <Button size="icon-sm" variant="ghost" aria-label={t("common:close")} onClick={onClose}>
              <XIcon className="size-4" />
            </Button>
          </ActionHint>
        )}
      </header>
      <div
        className={`h-0.5 w-full rounded-full ${control === "human" ? "bg-success/60" : "bg-border"}`}
        aria-hidden="true"
      />

      <div className="relative min-h-0 flex-1 rounded-xl bg-muted/60 p-3">
        <div
          ref={screen}
          aria-label={t("vm.screen")}
          className="size-full overflow-hidden rounded-lg"
        />
        {state === "stopped" && (
          <div className="absolute inset-0 grid place-items-center">
            <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
              {t("vm.isStopped")}
              <Button size="sm" onClick={() => void start()}>
                {t("vm.startIt")}
              </Button>
            </div>
          </div>
        )}
      </div>

      <form
        className="flex items-center gap-2 rounded-xl border bg-card px-3 py-1.5 [&>:first-child]:flex-1"
        onSubmit={paste}
      >
        <Input
          title={t("vm.pasteText")}
          hiddenLabel
          name="text"
          autoComplete="off"
          placeholder={t("vm.pasteText")}
          disabled={state !== "connected"}
          className="border-0 shadow-none"
        />
        <ActionHint label={t("vm.paste")}>
          <Button
            size="icon-sm"
            variant="ghost"
            type="submit"

            aria-label={t("vm.paste")}
            disabled={state !== "connected"}
          >
            <ArrowUpIcon className="size-4" />
          </Button>
        </ActionHint>
      </form>
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <div className="w-56">
          <Select
            title={t("vm.keyboard")}
            hiddenLabel
            required={false}
            value={info?.keyboard ?? "us"}
            disabled={state !== "connected"}
            onChange={(e) => void keyboard(e.target.value)}
            options={KEYBOARDS}
          />
        </div>
        <span className="min-w-0 flex-1">
          {control === "human"
            ? t("vm.watching")
            : botName
              ? t("vm.botSees", { name: botName })
              : t("vm.botsSee")}
        </span>
      </div>
      <p role="alert" className="text-sm text-destructive empty:hidden">
        {error}
      </p>
    </div>
  );
}

/** The console of one computer: a phone's screen for a phone, the VNC desktop for anything else. */
export function VmConsole(props: {
  vmId: string;
  botName?: string | undefined;
  onClose?: (() => void) | undefined;
  popout?: boolean | undefined;
}) {
  const { data: vms } = useQuery({ ...computerQueries.vms(), refetchOnMount: "always" });
  const phone = vms?.find((x) => x.id === props.vmId)?.os === "android";
  return phone ? <PhoneConsole {...props} /> : <DesktopConsole {...props} />;
}

/** The console in a modal dialog (Studio's computers list, a bot's chat card). Escape typed into the screen goes to the computer. */
export function VmDialog({
  vmId,
  botName,
  onClose,
}: {
  vmId: string;
  botName?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation(["studio"]);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-label={t("vm.computer")}
      className="m-auto h-[min(920px,94vh)] w-[min(1440px,96vw)] max-w-none rounded-2xl border bg-background p-5 text-foreground shadow-2xl backdrop:bg-black/50"
    >
      <VmConsole vmId={vmId} botName={botName} onClose={() => ref.current?.close()} />
    </dialog>
  );
}

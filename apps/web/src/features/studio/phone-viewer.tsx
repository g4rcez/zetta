import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowSquareOutIcon,
  ArrowUUpLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  DeviceMobileIcon,
  HandIcon,
  HouseIcon,
  KeyReturnIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from "react";

import { ActionHint } from "@/components/action-hint";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { ApiError, call } from "../chat/chat-client";
import { spotIn, type Spot } from "../reviews/anchors";
import { computerQueries } from "./studio-queries";

/** What a gesture on the picture is: a tap, a press and hold, or a swipe between two spots. */
export type Gesture =
  | { type: "click"; x: number; y: number }
  | { type: "long_press"; x: number; y: number }
  | { type: "swipe"; x1: number; y1: number; x2: number; y2: number; durationMs: number };

/** Moving less than this share of the picture is a tap. */
export const TAP_SLOP = 0.02;
/** Holding longer than this without moving is a press and hold. */
export const HOLD_MS = 600;

/**
 * What a pointer going down and up on the picture asks of the phone. `size` is the phone's screen in its own pixels (the size of the
 * picture it sent), so a spot on a picture of any size lands on the same pixel of the phone.
 */
export function gestureOf(
  from: Spot,
  to: Spot,
  elapsedMs: number,
  size: { width: number; height: number },
): Gesture {
  const px = (s: Spot) => ({ x: Math.round(s.x * size.width), y: Math.round(s.y * size.height) });
  const a = px(from);
  const b = px(to);
  if (Math.abs(to.x - from.x) < TAP_SLOP && Math.abs(to.y - from.y) < TAP_SLOP)
    return elapsedMs >= HOLD_MS ? { type: "long_press", ...a } : { type: "click", ...a };
  return {
    type: "swipe",
    x1: a.x,
    y1: a.y,
    x2: b.x,
    y2: b.y,
    durationMs: Math.max(100, Math.min(1500, Math.round(elapsedMs))),
  };
}

/** How often the picture is asked for: slowly while a bot works, faster while a person holds the phone. */
export const FRAME_MS = { watching: 1500, holding: 600 } as const;

/**
 * A phone's screen in a window: a picture that refreshes, the person's taps, swipes and holds sent to the phone, and Back, Home and a
 * text field. Like a desktop, the person has to take over before they can act; the bots wait until it is handed back.
 */
export function PhoneConsole({
  vmId,
  botName,
  onClose,
  popout = true,
}: {
  vmId: string;
  botName?: string | undefined;
  onClose?: (() => void) | undefined;
  popout?: boolean | undefined;
}) {
  const { t } = useTranslation(["studio", "common"]);
  const base = `/api/computer/vms/${vmId}`;
  const qc = useQueryClient();
  const { data: vms } = useQuery({ ...computerQueries.vms(), refetchOnMount: "always" });
  const info = vms?.find((x) => x.id === vmId);
  const control = info?.control ?? "agent";
  const holding = control === "human";
  const [png, setPng] = useState<string>();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [state, setState] = useState<"connecting" | "connected" | "stopped" | "unavailable">(
    "connecting",
  );
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const down = useRef<{ spot: Spot; at: number } | null>(null);
  const picture = useRef<HTMLImageElement>(null);

  // The picture. One request at a time, and none once the window is gone.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const r = await call<{ png: string }>(`${base}/screenshot`);
        if (cancelled) return;
        setPng(r.png);
        setState("connected");
      } catch (e) {
        if (cancelled) return;
        setState(e instanceof ApiError && e.code === "NOT_FOUND" ? "stopped" : "unavailable");
      }
      if (!cancelled)
        timer = setTimeout(() => void tick(), holding ? FRAME_MS.holding : FRAME_MS.watching);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [base, holding, attempt]);

  const refresh = () => qc.invalidateQueries({ queryKey: computerQueries.vms().queryKey });
  const send = (action: object) =>
    call(`${base}/action`, "POST", action).catch((e) =>
      setError(e instanceof ApiError ? e.message : t("phone.unavailable")),
    );
  const toggle = () =>
    call<{ vm: { control: "agent" | "human"; epoch: number } }>(`${base}/takeover`, "POST", {
      human: !holding,
      expected: control,
    }).then(
      () => refresh(),
      (e) => setError(e instanceof ApiError ? e.message : t("phone.unavailable")),
    );
  const start = () =>
    call(`${base}/start`, "POST").then(
      () => {
        setState("connecting");
        setAttempt((n) => n + 1);
        void refresh();
      },
      (e) => setError(e instanceof ApiError ? e.message : t("phone.unavailable")),
    );

  const spotOf = (e: PointerEvent): Spot => {
    const box = picture.current?.getBoundingClientRect();
    return box ? spotIn(box, e.clientX, e.clientY) : { x: 0, y: 0 };
  };
  const release = (e: PointerEvent) => {
    const start = down.current;
    down.current = null;
    if (!start || !size || !holding) return;
    void send(gestureOf(start.spot, spotOf(e), Date.now() - start.at, size));
  };
  const type = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const text = String(new FormData(form).get("text") ?? "");
    if (!text) return;
    void call(`${base}/paste`, "POST", { text }).then(
      () => form.reset(),
      (err) => setError(err instanceof ApiError ? err.message : t("phone.unavailable")),
    );
  };

  const title = info ? info.name : t("phone.yourPhone");
  const status =
    state === "stopped"
      ? t("vm.status.stopped")
      : state === "connecting"
        ? t("vm.status.connecting")
        : state === "unavailable"
          ? t("phone.unavailable")
          : holding
            ? botName
              ? t("vm.status.botWaits", { name: botName })
              : t("vm.status.botsWait")
            : botName
              ? t("vm.status.botCanUse", { name: botName })
              : t("vm.status.botsCanUse");
  const live = state === "connected";

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <header className="flex items-center gap-3">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full bg-success/15 text-success"
          aria-hidden="true"
        >
          <DeviceMobileIcon className="size-5" />
        </span>
        <div className="mr-auto min-w-0">
          <h2 className="truncate text-lg font-semibold leading-tight">{title}</h2>
          <p role="status" className="truncate text-sm text-muted-foreground">
            {status}
          </p>
        </div>
        {state !== "stopped" && (
          <Button size="sm" onClick={() => void toggle()} aria-pressed={holding}>
            {holding ? (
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
                window.open(
                  `/computer/${vmId}`,
                  `zetta-computer-${vmId}`,
                  "popup,width=520,height=980",
                );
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
        className={`h-0.5 w-full rounded-full ${holding ? "bg-success/60" : "bg-border"}`}
        aria-hidden="true"
      />

      <div className="relative grid min-h-0 flex-1 place-items-center rounded-xl bg-muted/60 p-3">
        {png ? (
          <div
            role="group"
            aria-label={t("phone.screen")}
            className={`relative max-h-full touch-none select-none ${holding ? "cursor-pointer" : "cursor-default"}`}
            onPointerDown={(e) => {
              if (!holding) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              down.current = { spot: spotOf(e), at: Date.now() };
            }}
            onPointerUp={release}
            onPointerCancel={() => (down.current = null)}
          >
            {/* No zoom: a tap or a drag on the picture is sent to the phone. */}
            <img
              ref={picture}
              src={`data:image/png;base64,${png}`}
              alt={t("phone.screen")}
              draggable={false}
              onLoad={(e) =>
                setSize({
                  width: e.currentTarget.naturalWidth,
                  height: e.currentTarget.naturalHeight,
                })
              }
              className="block max-h-[70vh] max-w-full rounded-lg border bg-black"
            />
          </div>
        ) : state === "connecting" ? (
          <p className="text-sm text-muted-foreground">{t("phone.starting")}</p>
        ) : null}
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

      <div className="flex items-center gap-2">
        <ActionHint label={t("phone.back")}>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={t("phone.back")}
            disabled={!live || !holding}
            onClick={() => void send({ type: "back" })}
          >
            <ArrowUUpLeftIcon className="size-4" />
          </Button>
        </ActionHint>
        <ActionHint label={t("phone.home")}>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={t("phone.home")}
            disabled={!live || !holding}
            onClick={() => void send({ type: "home" })}
          >
            <HouseIcon className="size-4" />
          </Button>
        </ActionHint>
        <ActionHint label={t("phone.enter")}>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={t("phone.enter")}
            disabled={!live || !holding}
            onClick={() => void send({ type: "key", key: "Return" })}
          >
            <KeyReturnIcon className="size-4" />
          </Button>
        </ActionHint>
        <form
          className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border bg-card px-3 py-1.5 [&>:first-child]:flex-1"
          onSubmit={type}
        >
          <Input
            title={t("phone.typeText")}
            hiddenLabel
            name="text"
            autoComplete="off"
            placeholder={t("phone.typeText")}
            disabled={!live || !holding}
            className="border-0 shadow-none"
          />
          <ActionHint label={t("phone.send")}>
            <Button
              size="icon-sm"
              variant="ghost"
              type="submit"
              aria-label={t("phone.send")}
              disabled={!live || !holding}
            >
              <ArrowUpIcon className="size-4" />
            </Button>
          </ActionHint>
        </form>
      </div>
      <p className="text-sm text-muted-foreground">
        {holding ? t("phone.hint") : t("phone.takeToUse")}
      </p>
      <p role="alert" className="text-sm text-destructive empty:hidden">
        {error}
      </p>
    </div>
  );
}

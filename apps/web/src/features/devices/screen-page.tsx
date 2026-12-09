import {
  ArrowLeftIcon,
  ArrowsClockwiseIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
} from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { ActionHint } from "@/components/action-hint";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { computerQueries } from "../studio/studio-queries";
import { fetchFrame, ScreenError, type ScreenFailure } from "./screen-api";

/** Time between pictures while the page is on screen and live. */
export const FRAME_EVERY_MS = 1_500;
type Mode = "live" | "paused";
type Fit = "fit" | "full";

/**
 * The picture of one computer's screen, renewed while this tab is visible. View only: nothing here sends a click or a key. The picture
 * is held in memory as an object URL and replaced by the next one; nothing is stored.
 */
export function ScreenPage({ id }: { id: string }) {
  const { t } = useTranslation(["devices"]);
  const list = useInfiniteQuery(computerQueries.devices());
  const computer = list.data ? flatItems(list.data).find((d) => d.id === id) : undefined;
  const [mode, setMode] = useState<Mode>("live");
  const [fit, setFit] = useState<Fit>("fit");
  const [src, setSrc] = useState<string>();
  const [failure, setFailure] = useState<ScreenFailure>();
  const [takenAt, setTakenAt] = useState<number>();
  const inFlight = useRef<AbortController>(undefined);
  const current = useRef<string>(undefined);

  const take = useCallback(async () => {
    if (inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const blob = await fetchFrame(id, controller.signal);
      const next = URL.createObjectURL(blob);
      if (current.current) URL.revokeObjectURL(current.current);
      current.current = next;
      setSrc(next);
      setTakenAt(Date.now());
      setFailure(undefined);
    } catch (e) {
      if (!controller.signal.aborted) setFailure(e instanceof ScreenError ? e.failure : "OTHER");
    } finally {
      if (inFlight.current === controller) inFlight.current = undefined;
    }
  }, [id]);

  // Live: one picture now and one every interval, only while the tab is visible, and none while the computer says no.
  const stopped = failure === "DENIED" || failure === "UNSUPPORTED" || failure === "UNREACHABLE";
  useEffect(() => {
    if (mode !== "live") return;
    const tick = () => {
      if (document.visibilityState === "visible") void take();
    };
    tick();
    const timer = stopped ? undefined : setInterval(tick, FRAME_EVERY_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [mode, take, stopped]);
  // Leaving: the last picture is let go, and one still on its way is dropped.
  useEffect(
    () => () => {
      inFlight.current?.abort();
      if (current.current) URL.revokeObjectURL(current.current);
    },
    [],
  );

  const name = computer?.name ?? t("screen.thisComputer");
  const live = mode === "live";
  return (
    <PageFrame width="form">
      <PageHeader icon={MonitorIcon} title={t("screen.title", { name })} lede={t("screen.intro")} />
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/devices"
          className="inline-flex h-8 items-center gap-2 rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ArrowLeftIcon aria-hidden size={16} />
          {t("run.back")}
        </Link>
        <Button size="sm" variant="outline" onClick={() => setMode(live ? "paused" : "live")}>
          {live ? <PauseIcon aria-hidden size={16} /> : <PlayIcon aria-hidden size={16} />}
          {live ? t("screen.pause") : t("screen.resume")}
        </Button>
        <ActionHint label={t("screen.refresh")}>
          <Button
            size="sm"
            variant="outline"
            aria-label={t("screen.refresh")}
            onClick={() => void take()}
          >
            <ArrowsClockwiseIcon aria-hidden size={16} />
          </Button>
        </ActionHint>
        <Button size="sm" variant="outline" onClick={() => setFit(fit === "fit" ? "full" : "fit")}>
          {fit === "fit" ? t("screen.fullSize") : t("screen.fitScreen")}
        </Button>
        <span role="status" className="ml-auto text-xs text-muted-foreground">
          {failure
            ? t(`screen.failure.${failure}`)
            : takenAt === undefined
              ? t("screen.loading")
              : live
                ? t("screen.live")
                : t("screen.paused")}
        </span>
      </div>
      {/* pinch-zoom: the browser's own pinch works on the picture; panning is the scroll of this box. */}
      <div
        className="max-h-[75svh] overflow-auto rounded-md border bg-card"
        style={{ touchAction: "pan-x pan-y pinch-zoom" }}
      >
        {/* No zoom: a live screen with its own pinch and scroll panning in this box. */}
        {src ? (
          <img
            src={src}
            alt={t("screen.alt", { name })}
            draggable={false}
            className={fit === "fit" ? "block h-auto w-full" : "block h-auto max-w-none"}
          />
        ) : (
          <p className="p-6 text-sm text-muted-foreground">
            {failure ? t(`screen.failure.${failure}`) : t("screen.loading")}
          </p>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("screen.viewOnly")}</p>
    </PageFrame>
  );
}

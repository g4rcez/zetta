import { VideoPlayer } from "@g4rcez/components/video-player";
import { useRef, useState, type PointerEvent, type RefObject } from "react";

import { ActionHint } from "@/components/action-hint";
import { useTranslation } from "@/i18n";
import {
  anchorFromDrag,
  clockOf,
  pinStyle,
  pinVisible,
  spotIn,
  type NoteAnchor,
  type Spot,
} from "./anchors";

/** A note's place over the picture. `draft` is the one being written; the numbers match the list. */
export type Pin = { key: string; n: number | null; anchor: NoteAnchor; draft?: boolean };

/** The pins and areas on a picture. They only mark: the list holds the notes, so they take no clicks. */
function Pins({ pins, currentMs }: { pins: readonly Pin[]; currentMs: number | null }) {
  return (
    <>
      {pins.map((p) => {
        const style = pinStyle(p.anchor);
        if (!style || !pinVisible(p.anchor, currentMs)) return null;
        const line = p.draft ? "border-dashed border-primary" : "border-primary";
        return p.anchor.kind === "region" ? (
          <span
            key={p.key}
            aria-hidden="true"
            className={`pointer-events-none absolute border-2 bg-primary/10 ${line}`}
            style={style}
          />
        ) : (
          <span
            key={p.key}
            aria-hidden="true"
            className={`pointer-events-none absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 bg-background text-[11px] font-semibold text-primary shadow ${line}`}
            style={style}
          >
            {p.n ?? "+"}
          </span>
        );
      })}
    </>
  );
}

/** Where the person is dragging, as shares of the picture, for the area drawn while they drag. */
type Drag = { from: Spot; to: Spot };

/**
 * The layer over a picture that takes a click (a spot) or a drag (an area). `target` is the picture whose box the shares are of, and
 * `bottom` keeps the bottom strip of a video free for its own controls.
 */
function PickLayer({
  target,
  bottom,
  momentMs,
  onPick,
}: {
  target: RefObject<HTMLElement | null>;
  bottom: number;
  momentMs: () => number | undefined;
  onPick: (anchor: NoteAnchor) => void;
}) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const spot = (e: PointerEvent) => {
    const box = target.current?.getBoundingClientRect();
    return box ? spotIn(box, e.clientX, e.clientY) : { x: 0, y: 0 };
  };
  const shown = drag ? anchorFromDrag(drag.from, drag.to) : null;
  return (
    <div
      className="absolute inset-x-0 top-0 cursor-crosshair touch-none"
      style={{ bottom }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const at = spot(e);
        setDrag({ from: at, to: at });
      }}
      onPointerMove={(e) => drag && setDrag({ ...drag, to: spot(e) })}
      onPointerUp={(e) => {
        if (!drag) return;
        const end = spot(e);
        setDrag(null);
        onPick(anchorFromDrag(drag.from, end, momentMs()));
      }}
      onPointerCancel={() => setDrag(null)}
    >
      {shown?.kind === "region" && (
        <Pins pins={[{ key: "drag", n: null, anchor: shown, draft: true }]} currentMs={null} />
      )}
    </div>
  );
}

/** A video with notes pinned to it. `video` is the element, for the page to read the time from and to move. */
export function VideoStage({
  video,
  src,
  title,
  pins,
  currentMs,
  onTime,
  onDuration,
  onPick,
  markers,
  durationMs,
  onJump,
}: {
  video: RefObject<HTMLVideoElement | null>;
  src: string;
  title: string;
  pins: readonly Pin[];
  currentMs: number;
  onTime: (ms: number) => void;
  onDuration: (ms: number) => void;
  onPick: (anchor: NoteAnchor) => void;
  /** The moments that have notes, for the strip under the video. */
  markers: readonly { key: string; timeMs: number }[];
  durationMs: number;
  onJump: (ms: number) => void;
}) {
  const { t } = useTranslation(["reviews"]);
  return (
    <div className="space-y-2">
      <div className="relative mx-auto w-fit max-w-full">
        <VideoPlayer
          ref={video}
          src={src}
          label={title}
          preload="metadata"
          className="block max-h-[70vh] max-w-full rounded-lg border bg-black"
          onTimeUpdate={(e) => onTime(Math.round(e.currentTarget.currentTime * 1000))}
          onSeeked={(e) => onTime(Math.round(e.currentTarget.currentTime * 1000))}
          onLoadedMetadata={(e) => onDuration(Math.round(e.currentTarget.duration * 1000))}
        />
        {/* The bottom 48 px stay the player's own controls. */}
        <PickLayer
          target={video}
          bottom={48}
          momentMs={() => Math.round((video.current?.currentTime ?? 0) * 1000)}
          onPick={onPick}
        />
        <div className="pointer-events-none absolute inset-x-0 top-0" style={{ bottom: 48 }}>
          <Pins pins={pins} currentMs={currentMs} />
        </div>
      </div>
      {markers.length > 0 && durationMs > 0 && (
        <div
          role="group"
          aria-label={t("player.markers")}
          className="relative mx-auto h-3 w-full max-w-full rounded-full bg-muted"
        >
          {markers.map((m) => (
            <ActionHint key={m.key} label={t("notes.jump", { time: clockOf(m.timeMs) })}>
              <button
                type="button"
                aria-label={t("notes.jump", { time: clockOf(m.timeMs) })}
                className="absolute top-0 h-3 w-2 -translate-x-1/2 rounded-sm bg-primary focus-visible:outline-2 focus-visible:outline-ring"
                style={{ left: `${Math.min(100, (m.timeMs / durationMs) * 100)}%` }}
                onClick={() => onJump(m.timeMs)}
              />
            </ActionHint>
          ))}
        </div>
      )}
    </div>
  );
}

/** A picture with notes pinned to it. */
export function ImageStage({
  src,
  title,
  pins,
  onPick,
}: {
  src: string;
  title: string;
  pins: readonly Pin[];
  onPick: (anchor: NoteAnchor) => void;
}) {
  const image = useRef<HTMLImageElement>(null);
  return (
    <div className="relative mx-auto w-fit max-w-full">
      {/* No zoom: a click or a drag on the picture pins a note to it. */}
      <img
        ref={image}
        src={src}
        alt={title}
        draggable={false}
        className="block max-h-[70vh] max-w-full rounded-lg border bg-muted"
      />
      <PickLayer target={image} bottom={0} momentMs={() => undefined} onPick={onPick} />
      <div className="pointer-events-none absolute inset-0">
        <Pins pins={pins} currentMs={null} />
      </div>
    </div>
  );
}

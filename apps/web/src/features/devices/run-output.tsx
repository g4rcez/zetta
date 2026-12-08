import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";
import type { RunEnd } from "./run-api";

type Phase = "connecting" | "live" | "ended" | "unavailable";
/** Characters kept on screen; a command that prints for hours shows its latest part. */
const KEEP = 200_000;

/**
 * What a command prints, as it prints it. The server keeps a run for a few minutes, so a page that opens late, or reconnects, reads it from
 * the start (the text starts over on each connection). Nothing here is stored.
 */
export function RunOutput({ url, onEnd }: { url: string; onEnd: (end: RunEnd) => void }) {
  const { t } = useTranslation(["devices"]);
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("connecting");
  const pre = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);
  // The callback changes on every render of the page; the stream must not restart for it.
  const ended = useRef(onEnd);
  ended.current = onEnd;
  useEffect(() => {
    setText("");
    setPhase("connecting");
    const source = new EventSource(url, { withCredentials: true });
    source.onopen = () => {
      setText("");
      setPhase("live");
    };
    source.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data) as { type?: string; text?: string };
        if (ev.type === "chunk" && typeof ev.text === "string") {
          const piece = ev.text;
          setText((old) =>
            old.length + piece.length > KEEP ? (old + piece).slice(-KEEP) : old + piece,
          );
        } else if (ev.type === "end") {
          setPhase("ended");
          source.close();
          ended.current(ev as unknown as RunEnd);
        } else if (ev.type === "error") setPhase("unavailable");
      } catch {
        /* a frame that is not ours */
      }
    };
    // A dropped connection retries by itself; a refusal (the run is gone or is not yours) closes it for good.
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED)
        setPhase((p) => (p === "ended" ? p : "unavailable"));
    };
    return () => source.close();
  }, [url]);
  // Follows the newest line only while the reader sits at the bottom.
  useLayoutEffect(() => {
    const el = pre.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  const empty =
    phase === "unavailable"
      ? t("run.output.unavailable")
      : phase === "ended"
        ? t("run.output.none")
        : t("run.output.waiting");
  return (
    <div className="space-y-1">
      <pre
        ref={pre}
        tabIndex={0}
        aria-label={t("run.output.label")}
        aria-live="off"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
        }}
        className="max-h-[50dvh] min-h-32 overflow-auto overscroll-contain rounded-lg border bg-muted/40 p-3 font-mono text-sm leading-5 break-all whitespace-pre-wrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {text || <span className="text-muted-foreground">{empty}</span>}
      </pre>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full bg-muted-foreground/50",
            phase === "live" && "animate-pulse bg-primary motion-reduce:animate-none",
          )}
        />
        {t(`run.output.status.${phase}`)}
      </p>
    </div>
  );
}

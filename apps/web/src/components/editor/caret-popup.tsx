import type { EditorView } from "@codemirror/view";
import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { useLayoutEffect, useState, type ReactNode, type RefObject } from "react";

import { cn } from "@zetta/ui/lib/utils";

const EDGE = 8;
/** The list never gets shorter than this, even in a very small window: it scrolls instead. */
const MIN_HEIGHT = 120;

/**
 * The rectangle of the character at `at`, for a popup that follows the text. Null when the editor cannot say (the position is out of
 * view, or there is no layout): the popup then sits by the box.
 */
export function caretRect(view: Pick<EditorView, "coordsAtPos">, at: number): DOMRect | null {
  let c: ReturnType<EditorView["coordsAtPos"]>;
  try {
    c = view.coordsAtPos(at);
  } catch {
    return null;
  }
  if (!c) return null;
  const height = c.bottom - c.top;
  return {
    x: c.left,
    y: c.top,
    left: c.left,
    right: c.left,
    top: c.top,
    bottom: c.bottom,
    width: 0,
    height,
    toJSON: () => ({}),
  };
}

type CaretPopupProps = {
  viewRef?: RefObject<EditorView | null> | undefined;
  /** Where the `@`, `#` or `/` that opened it is: the popup stays there while the person types on. */
  at: number;
  /** The side tried first; the other one is used when this one has no room. */
  side: "above" | "below";
  children: ReactNode;
};

/** A small list that opens at a place in the text, kept inside the window. */
export function CaretPopup({ viewRef, at, side, children }: CaretPopupProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [placed, setPlaced] = useState<{ left: number; top: number }>();

  useLayoutEffect(() => {
    const view = viewRef?.current;
    if (!element || !view || !caretRect(view, at)) return setPlaced(undefined);
    let live = true;
    const anchor = {
      getBoundingClientRect: () => caretRect(view, at) ?? view.dom.getBoundingClientRect(),
      contextElement: view.dom,
    };
    const update = () =>
      void computePosition(anchor, element, {
        strategy: "fixed",
        placement: side === "above" ? "top-start" : "bottom-start",
        middleware: [
          offset(4),
          flip({ padding: EDGE }),
          shift({ padding: EDGE }),
          size({
            padding: EDGE,
            apply({ availableHeight, elements }) {
              elements.floating.style.maxHeight = `${Math.max(MIN_HEIGHT, availableHeight)}px`;
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (live) setPlaced({ left: x, top: y });
      });
    const stop = autoUpdate(anchor, element, update);
    return () => {
      live = false;
      stop();
    };
  }, [element, viewRef, at, side]);

  return (
    <div
      ref={setElement}
      data-caret-popup=""
      style={placed ? { position: "fixed", ...placed } : undefined}
      className={cn(
        "z-50 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border bg-popover shadow-md",
        !placed && "absolute left-0",
        !placed && (side === "above" ? "bottom-full mb-1" : "top-full mt-1"),
      )}
    >
      {children}
    </div>
  );
}

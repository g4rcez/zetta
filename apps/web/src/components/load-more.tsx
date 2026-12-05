import { useEffect, useRef } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";

/** How many pages load by themselves while the end never leaves the screen. It stops a server that keeps failing being asked for ever. */
const AUTO_LOADS = 5;

/**
 * Calls `onNear` when the element holding the returned ref scrolls into view, and again after each page if it is still there
 * (`loading` goes back to false): a page that adds little or nothing would otherwise leave the end on screen with nothing to ask.
 */
export function useNearEnd<E extends HTMLElement>(onNear: () => void, loading = false) {
  const end = useRef<E>(null);
  const call = useRef(onNear);
  call.current = onNear;
  const inARow = useRef(0);
  useEffect(() => {
    const el = end.current;
    if (loading || !el || typeof IntersectionObserver === "undefined") return;
    // An observer reports once when it starts watching, so each page that arrives is looked at.
    const watch = new IntersectionObserver((seen) => {
      if (!seen.some((s) => s.isIntersecting)) inARow.current = 0;
      else if (inARow.current < AUTO_LOADS) {
        inARow.current += 1;
        call.current();
      }
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [loading]);
  return end;
}

export type LoadMoreProps = {
  hasMore: boolean;
  loading: boolean;
  onMore: () => void;
  /** What the button says; "Load more" without it. */
  label?: string;
  /** `li` inside a list, `div` anywhere else. */
  as?: "li" | "div";
  className?: string;
  /** `press`: only the button loads; the caller has its own sense of when the end is reached (the chat log). */
  trigger?: "visible" | "press";
};

/**
 * The end of a paged list: it loads the next page when scrolled to, and has a button for keyboards and for browsers with no
 * `IntersectionObserver`.
 */
export function LoadMore({
  hasMore,
  loading,
  onMore,
  label,
  as: Tag = "div",
  className,
  trigger = "visible",
}: LoadMoreProps) {
  const { t } = useTranslation(["shell", "common"]);
  const end = useNearEnd<HTMLLIElement & HTMLDivElement>(() => {
    if (trigger === "visible" && hasMore && !loading) onMore();
  }, loading);
  return (
    // Never the browser's scroll anchor: it would stay on screen while a page is added above it, which skips the new rows and leaves
    // nothing to scroll into view for the next page.
    <Tag ref={end} className={cn("[overflow-anchor:none]", hasMore && "p-3", className)}>
      {hasMore && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="w-full"
          disabled={loading}
          onClick={onMore}
        >
          {loading ? t("common:loading") : (label ?? t("list.loadMore"))}
        </Button>
      )}
    </Tag>
  );
}

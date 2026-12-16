import { useRef, type KeyboardEvent, type ReactNode } from "react";

export type TabOption<T extends string> = { id: T; label: ReactNode };

/** The DOM id of a tab: the tabpanel it controls names it in `aria-labelledby`. */
export const tabId = (panelId: string, id: string) => `${panelId}-tab-${id}`;

/**
 * A row of tabs that follows the WAI-ARIA "Tabs" pattern with automatic activation: the selected tab is the only tab stop, the arrows
 * move to the next or previous tab (wrapping) and select it, Home and End go to the first and last, and every tab points at the one
 * panel it controls (give that panel `id={panelId}` and `aria-labelledby={tabId(panelId, value)}`).
 */
export function TabList<T extends string>({
  label,
  value,
  options,
  onChange,
  panelId,
  className,
  tabClassName,
}: {
  label: string;
  value: T;
  options: readonly TabOption<T>[];
  onChange: (id: T) => void;
  /** The id of the tabpanel these tabs control. */
  panelId: string;
  className?: string;
  tabClassName: (active: boolean) => string;
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focused = options.findIndex((o) => buttons.current.get(o.id) === event.target);
    const from = focused >= 0 ? focused : options.findIndex((o) => o.id === value);
    const last = options.length - 1;
    const to =
      event.key === "ArrowRight"
        ? from >= last
          ? 0
          : from + 1
        : event.key === "ArrowLeft"
          ? from <= 0
            ? last
            : from - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : -1;
    const target = options[to];
    if (!target) return;
    event.preventDefault();
    onChange(target.id);
    buttons.current.get(target.id)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={className} onKeyDown={onKeyDown}>
      {options.map((option) => {
        const active = option.id === value;
        return (
          <button
            key={option.id}
            ref={(el) => {
              if (el) buttons.current.set(option.id, el);
              else buttons.current.delete(option.id);
            }}
            type="button"
            role="tab"
            id={tabId(panelId, option.id)}
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(option.id)}
            className={tabClassName(active)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

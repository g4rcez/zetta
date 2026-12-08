import { ViewportPortal, useStore } from "@xyflow/react";
import type { CanvasPresence } from "@zetta/core/canvas";

import { useTranslation } from "@/i18n";

/** A round mark with the first letter of a name, in the colour the person's cursor has on every screen. */
function PersonDot({ person }: { person: Pick<CanvasPresence, "name" | "color"> }) {
  return (
    <span
      className="grid size-7 place-items-center rounded-full border-2 border-background text-xs font-semibold text-white"
      style={{ backgroundColor: person.color }}
      aria-hidden="true"
    >
      {person.name.trim().slice(0, 1).toUpperCase() || "?"}
    </span>
  );
}

/** Who else has the board open, one dot each (a person with two tabs shows once). Their names are read by a screen reader and shown on hover. */
export function PresenceBar({ others }: { others: readonly CanvasPresence[] }) {
  const { t } = useTranslation(["canvas"]);
  const people = [...new Map(others.map((p) => [p.userId, p])).values()];
  if (!people.length) return null;
  return (
    <ul className="flex -space-x-2" aria-label={t("presence.label", { count: people.length })}>
      {people.map((p) => (
        <li key={p.userId} title={p.name}>
          <PersonDot person={p} />
          <span className="sr-only">{p.name}</span>
        </li>
      ))}
    </ul>
  );
}

/** The cursors of the others, drawn on the board where they are, the same size at every zoom. */
export function RemoteCursors({ others }: { others: readonly CanvasPresence[] }) {
  const zoom = useStore((s) => s.transform[2]);
  return (
    <ViewportPortal>
      {others.flatMap((p) =>
        p.cursor ? (
          <div
            key={p.connId}
            className="pointer-events-none absolute top-0 left-0"
            style={{
              transform: `translate(${p.cursor.x}px, ${p.cursor.y}px) scale(${1 / zoom})`,
              transformOrigin: "0 0",
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M1 1l5 13 2-5 5-2z" fill={p.color} stroke="white" strokeWidth="1" />
            </svg>
            <span
              className="ml-3 rounded px-1.5 py-0.5 text-[10px] whitespace-nowrap text-white"
              style={{ backgroundColor: p.color }}
            >
              {p.name}
            </span>
          </div>
        ) : (
          []
        ),
      )}
    </ViewportPortal>
  );
}

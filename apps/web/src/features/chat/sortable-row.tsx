import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react";
import { Reorder, useDragControls, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

import { MenuItem, MenuSeparator } from "@/components/ui";
import { useTranslation } from "@/i18n";

/** Where a row is in its list, and the way to move it without dragging. */
export type RowPlace = {
  /** Its position, from 0. */
  at: number;
  count: number;
  /** One place up (-1) or down (+1). */
  onMove: (delta: -1 | 1) => void;
};

/**
 * One draggable row of a sidebar list, inside a `Reorder.Group` (DESIGN.md "Sidebar order"). A mouse or pen drags the row; a finger on
 * it scrolls the list instead. `Alt+↑`/`Alt+↓` on a focused row move it, as do "Move up" and "Move down" in its menu.
 */
export function SortableRow({
  value,
  onMove,
  children,
}: {
  value: string;
  onMove: (delta: -1 | 1) => void;
  children: ReactNode;
}) {
  const controls = useDragControls();
  const reduce = useReducedMotion();
  return (
    <Reorder.Item
      as="li"
      value={value}
      dragListener={false}
      dragControls={controls}
      // "position" only: the default layout animation also scales the box and its text.
      layout="position"
      transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 600, damping: 40 }}
      tabIndex={-1}
      whileDrag={{ boxShadow: "0 4px 12px rgb(0 0 0 / 0.24)" }}
      onPointerDown={(e) => {
        if (e.button !== 0 || e.pointerType === "touch") return;
        // A menu opened from the row is drawn elsewhere, but its events still reach here.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if ((e.target as Element).closest("[data-no-drag]")) return;
        controls.start(e);
      }}
      onKeyDown={(e) => {
        if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        onMove(e.key === "ArrowUp" ? -1 : 1);
      }}
      // A picture would start the browser's own drag and take the pointer away from this one.
      className="relative rounded-xl bg-sidebar select-none [&_img]:pointer-events-none"
    >
      {children}
    </Reorder.Item>
  );
}

/** "Move up" and "Move down", for a row's menu: the same move as dragging. */
export function MoveMenuItems({ place }: { place: RowPlace }) {
  const { t } = useTranslation(["chat"]);
  return (
    <>
      <MenuItem
        title={t("sidebar.moveUp")}
        disabled={place.at <= 0}
        onClick={() => place.onMove(-1)}
      >
        <ArrowUpIcon />
        {t("sidebar.moveUp")}
      </MenuItem>
      <MenuItem
        title={t("sidebar.moveDown")}
        disabled={place.at >= place.count - 1}
        onClick={() => place.onMove(1)}
      >
        <ArrowDownIcon />
        {t("sidebar.moveDown")}
      </MenuItem>
      <MenuSeparator />
    </>
  );
}

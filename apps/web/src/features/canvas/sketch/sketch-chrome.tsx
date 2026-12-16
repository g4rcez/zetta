import {
  ArrowLineDownIcon,
  ArrowLineUpIcon,
  ArrowUUpLeftIcon,
  ArrowUUpRightIcon,
  CircleIcon,
  CopyIcon,
  CornersOutIcon,
  CursorIcon,
  EraserIcon,
  HandIcon,
  ImageSquareIcon,
  MinusIcon,
  PencilSimpleIcon,
  PlusIcon,
  SquareIcon,
  TextTIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { cn } from "@zetta/ui/lib/utils";
import type { ReactNode } from "react";

import { ActionHint } from "@/components/action-hint";
import { useTranslation } from "@/i18n";
import {
  FILL_COLORS,
  SKETCH_SIZES,
  STROKE_COLORS,
  type SketchSize,
  type SketchStyle,
  type SketchTool,
  type StyleField,
} from "./sketch-model";

const CARD = "rounded-xl border bg-card text-card-foreground shadow-lg";
const ICON_BUTTON =
  "grid size-9 place-items-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-40";

type ToolButtonProps = {
  label: string;
  children: ReactNode;
  onClick: () => void;
  side?: "top" | "bottom" | "left" | "right";
  active?: boolean;
  disabled?: boolean;
};

/** An icon-only button of the editor: its name is the tooltip and the accessible name. `active` marks the chosen tool. */
function ToolButton({
  label,
  children,
  onClick,
  side = "bottom",
  active,
  disabled,
}: ToolButtonProps) {
  return (
    <ActionHint label={label} side={side}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          ICON_BUTTON,
          active &&
            "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground",
        )}
      >
        {children}
      </button>
    </ActionHint>
  );
}

const TOOL_ICON: Record<SketchTool, ReactNode> = {
  select: <CursorIcon size={18} />,
  hand: <HandIcon size={18} />,
  pencil: <PencilSimpleIcon size={18} />,
  eraser: <EraserIcon size={18} />,
  rectangle: <SquareIcon size={18} />,
  ellipse: <CircleIcon size={18} />,
  text: <TextTIcon size={18} />,
};
const TOOL_KEY = {
  select: "sketch.tools.select",
  hand: "sketch.tools.hand",
  pencil: "sketch.tools.pencil",
  eraser: "sketch.tools.eraser",
  rectangle: "sketch.tools.rectangle",
  ellipse: "sketch.tools.ellipse",
  text: "sketch.tools.text",
} as const satisfies Record<SketchTool, string>;
const TOOL_ORDER = [
  "select",
  "hand",
  "pencil",
  "eraser",
  "rectangle",
  "ellipse",
  "text",
] as const satisfies readonly SketchTool[];

/** The tools in one pill at the top centre, as in Excalidraw and tldraw. */
export function SketchToolbar({
  tool,
  onTool,
  onImage,
  disabled,
}: {
  tool: SketchTool;
  onTool: (tool: SketchTool) => void;
  onImage: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation(["canvas"]);
  return (
    <div
      role="toolbar"
      aria-label={t("sketch.toolbar")}
      className={cn(CARD, "pointer-events-auto flex items-center gap-0.5 p-1")}
    >
      {TOOL_ORDER.map((id) => (
        <ToolButton
          key={id}
          label={t(TOOL_KEY[id])}
          active={tool === id}
          disabled={disabled}
          onClick={() => onTool(id)}
        >
          {TOOL_ICON[id]}
        </ToolButton>
      ))}
      <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
      <ToolButton label={t("sketch.tools.image")} disabled={disabled} onClick={onImage}>
        <ImageSquareIcon size={18} />
      </ToolButton>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

type SwatchesProps = {
  label: string;
  colors: readonly string[];
  value: string;
  onPick: (color: string) => void;
  /** The label of the transparent swatch, when the row has one. */
  noneLabel?: string;
};

function Swatches({ label, colors, value, onPick, noneLabel }: SwatchesProps) {
  const custom = !colors.includes(value) && value !== "transparent";
  return (
    <Field label={label}>
      <div className="flex flex-wrap items-center gap-1.5">
        {colors.map((color) => (
          // No hint: a swatch is the colour it sets, and its name is the colour code.
          <button
            key={color}
            type="button"
            // Not translated: a colour code.
            aria-label={color === "transparent" ? noneLabel : color}
            aria-pressed={value === color}
            onClick={() => onPick(color)}
            style={color === "transparent" ? undefined : { backgroundColor: color }}
            className={cn(
              "size-6 rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-primary",
              color === "transparent" &&
                "bg-[linear-gradient(135deg,transparent_45%,var(--color-destructive,#e03131)_45%,var(--color-destructive,#e03131)_55%,transparent_55%)]",
              value === color && "ring-2 ring-primary ring-offset-1 ring-offset-card",
            )}
          />
        ))}
        {/* No hint: a colour well shows the colour it holds. */}
        <input
          type="color"
          // Not translated: a colour code.
          aria-label={value}
          value={value.length === 7 ? value : "#1e1e1e"}
          onChange={(e) => onPick(e.target.value)}
          className={cn(
            "size-6 cursor-pointer rounded-md border border-border bg-transparent p-0",
            custom && "ring-2 ring-primary ring-offset-1 ring-offset-card",
          )}
        />
      </div>
    </Field>
  );
}

const SIZE_KEY = {
  small: "sketch.panel.small",
  medium: "sketch.panel.medium",
  large: "sketch.panel.large",
} as const satisfies Record<SketchSize, string>;
const SIZE_DOT: Record<SketchSize, string> = {
  small: "size-1.5",
  medium: "size-2.5",
  large: "size-4",
};

export type SketchActions = {
  onDuplicate: () => void;
  onDelete: () => void;
  onForward: () => void;
  onBackward: () => void;
};

/** The style panel on the left: only the settings the tool or the selected layer has, and the actions on a selection. */
export function StylePanel({
  fields,
  style,
  onChange,
  actions,
}: {
  fields: StyleField[];
  style: SketchStyle;
  onChange: (patch: Partial<SketchStyle>, changed: StyleField) => void;
  actions: SketchActions | undefined;
}) {
  const { t } = useTranslation(["canvas"]);
  if (!fields.length && !actions) return null;
  return (
    <aside
      aria-label={t("sketch.panel.label")}
      className={cn(
        CARD,
        "pointer-events-auto flex w-48 flex-col gap-3 p-3 max-sm:w-full max-sm:flex-row max-sm:flex-wrap max-sm:gap-x-4 max-sm:gap-y-2",
      )}
    >
      {fields.includes("stroke") ? (
        <Swatches
          label={t("sketch.panel.stroke")}
          colors={STROKE_COLORS}
          value={style.stroke}
          onPick={(stroke) => onChange({ stroke }, "stroke")}
        />
      ) : null}
      {fields.includes("fill") ? (
        <Swatches
          label={t("sketch.panel.fill")}
          colors={FILL_COLORS}
          value={style.fill}
          noneLabel={t("sketch.panel.noFill")}
          onPick={(fill) => onChange({ fill }, "fill")}
        />
      ) : null}
      {fields.includes("size") ? (
        <Field label={t("sketch.panel.size")}>
          <div className="flex gap-1.5">
            {SKETCH_SIZES.map((size) => (
              <ToolButton
                key={size}
                side="top"
                label={t(SIZE_KEY[size])}
                active={style.size === size}
                onClick={() => onChange({ size }, "size")}
              >
                <span
                  aria-hidden="true"
                  className={cn("rounded-full bg-current", SIZE_DOT[size])}
                />
              </ToolButton>
            ))}
          </div>
        </Field>
      ) : null}
      {fields.includes("opacity") ? (
        <Field label={t("sketch.panel.opacity")}>
          <input
            type="range"
            min={10}
            max={100}
            step={5}
            value={Math.round(style.opacity * 100)}
            aria-label={t("sketch.panel.opacity")}
            onChange={(e) => onChange({ opacity: Number(e.target.value) / 100 }, "opacity")}
            className="w-full accent-[var(--color-primary,#6965db)]"
          />
        </Field>
      ) : null}
      {actions ? (
        <Field label={t("sketch.panel.layer")}>
          <div className="flex flex-wrap gap-1">
            <ToolButton
              side="top"
              label={t("sketch.actions.backward")}
              onClick={actions.onBackward}
            >
              <ArrowLineDownIcon size={16} />
            </ToolButton>
            <ToolButton side="top" label={t("sketch.actions.forward")} onClick={actions.onForward}>
              <ArrowLineUpIcon size={16} />
            </ToolButton>
            <ToolButton
              side="top"
              label={t("sketch.actions.duplicate")}
              onClick={actions.onDuplicate}
            >
              <CopyIcon size={16} />
            </ToolButton>
            <ToolButton side="top" label={t("sketch.actions.delete")} onClick={actions.onDelete}>
              <TrashIcon size={16} />
            </ToolButton>
          </div>
        </Field>
      ) : null}
    </aside>
  );
}

/** Zoom and history at the bottom left: undo and redo, zoom out, the level (a click fits the page), zoom in. */
export function ZoomBar({
  zoom,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onZoomIn,
  onZoomOut,
  onFit,
}: {
  zoom: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
}) {
  const { t } = useTranslation(["canvas"]);
  return (
    <div className="pointer-events-auto flex items-center gap-2">
      <div className={cn(CARD, "flex items-center p-1")}>
        <ToolButton side="top" label={t("sketch.zoomOut")} onClick={onZoomOut}>
          <MinusIcon size={16} />
        </ToolButton>
        {/* No hint: it shows the zoom level in text; the label says what a click does. */}
        <button
          type="button"
          aria-label={t("sketch.fit")}
          onClick={onFit}
          className="h-9 min-w-14 rounded-lg px-2 text-xs tabular-nums text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
        >
          {Math.round(zoom * 100)}%
        </button>
        <ToolButton side="top" label={t("sketch.zoomIn")} onClick={onZoomIn}>
          <PlusIcon size={16} />
        </ToolButton>
        <ToolButton side="top" label={t("sketch.fit")} onClick={onFit}>
          <CornersOutIcon size={16} />
        </ToolButton>
      </div>
      <div className={cn(CARD, "flex items-center p-1")}>
        <ToolButton side="top" label={t("sketch.undo")} disabled={!canUndo} onClick={onUndo}>
          <ArrowUUpLeftIcon size={16} />
        </ToolButton>
        <ToolButton side="top" label={t("sketch.redo")} disabled={!canRedo} onClick={onRedo}>
          <ArrowUUpRightIcon size={16} />
        </ToolButton>
      </div>
    </div>
  );
}

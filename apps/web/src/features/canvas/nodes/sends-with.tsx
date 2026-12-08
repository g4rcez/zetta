import {
  BooksIcon,
  ImageSquareIcon,
  NotePencilIcon,
  PackageIcon,
  PaperclipIcon,
  PencilSimpleLineIcon,
  XIcon,
} from "@phosphor-icons/react";
import type { CanvasNodeKind } from "@zetta/core/canvas";
import { cn } from "@zetta/ui/lib/utils";
import type { ComponentType } from "react";

import { ActionHint } from "@/components/action-hint";
import { useTranslation } from "@/i18n";
import type { WiredSource } from "../canvas-graph";

type IconType = ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
/** The name of each kind of node, as the key of its text (translated where it is shown). */
export const KIND_KEY = {
  chat: "node.chat",
  bot: "node.bot",
  room: "node.room",
  image: "node.image",
  note: "node.note",
  sketch: "node.sketch",
  memory: "node.memory",
  artifact: "node.artifact",
  frame: "node.frame",
  plugin: "node.plugin",
  workflow: "node.workflow",
  routine: "node.routine",
} as const satisfies Record<CanvasNodeKind, string>;

export const KIND_ICON: Partial<Record<CanvasNodeKind, IconType>> = {
  image: ImageSquareIcon,
  note: NotePencilIcon,
  sketch: PencilSimpleLineIcon,
  memory: BooksIcon,
  artifact: PackageIcon,
};

/**
 * The line above a chat node's box: what is wired into it and goes with the next message. Each item can be left out of this one message
 * with its ✕ (and put back); the wire stays, and so does the source on the board.
 */
export function SendsWith({
  sources,
  skipped,
  onToggle,
  disabled,
}: {
  sources: readonly WiredSource[];
  skipped: ReadonlySet<string>;
  onToggle: (nodeId: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["canvas"]);
  if (!sources.length) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 text-xs"
      role="group"
      aria-label={t("sends.label")}
    >
      <span className="flex items-center gap-1 text-muted-foreground">
        <PaperclipIcon size={13} aria-hidden={true} />
        {t("sends.with")}
      </span>
      {sources.map((s) => {
        const Icon = KIND_ICON[s.node.kind];
        const off = skipped.has(s.node.id);
        return (
          <span
            key={s.edgeId}
            className={cn(
              "flex max-w-48 items-center gap-1 rounded-full border bg-muted/50 py-0.5 pr-0.5 pl-2",
              off && "opacity-50",
            )}
          >
            {Icon ? <Icon size={13} aria-hidden={true} /> : null}
            <span className={cn("truncate", off && "line-through")}>{s.label}</span>
            <ActionHint
              label={
                off ? t("sends.include", { name: s.label }) : t("sends.skip", { name: s.label })
              }
            >
              <button
                type="button"
                className="nodrag flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-muted"
                aria-label={
                  off ? t("sends.include", { name: s.label }) : t("sends.skip", { name: s.label })
                }
                aria-pressed={off}
                disabled={disabled}
                onClick={() => onToggle(s.node.id)}
              >
                <XIcon size={11} aria-hidden={true} />
              </button>
            </ActionHint>
          </span>
        );
      })}
    </div>
  );
}

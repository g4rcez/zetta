import { Handle, Position } from "@xyflow/react";
import { cn } from "@zetta/ui/lib/utils";
import type { ReactNode } from "react";

import { useTranslation } from "@/i18n";
import { useTypingIn } from "../canvas-context";

/** Where a wire starts and ends on every node: its left edge takes wires in, its right edge sends them out. */
export function NodeHandles({ editable }: { editable: boolean }) {
  const cls = cn(
    "!size-3 !border-2 !border-background !bg-primary transition-opacity",
    editable ? "opacity-70 hover:opacity-100" : "pointer-events-none opacity-0",
  );
  return (
    <>
      <Handle type="target" position={Position.Left} className={cls} isConnectable={editable} />
      <Handle type="source" position={Position.Right} className={cls} isConnectable={editable} />
    </>
  );
}

/**
 * The box every node sits in: its border, the ring when it is selected, who is typing in it, and its wires' handles. Dragging it
 * anywhere moves it, except inside a part marked `nodrag`.
 */
export function NodeShell({
  nodeId,
  selected,
  editable,
  className,
  children,
}: {
  nodeId: string;
  selected: boolean | undefined;
  editable: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation(["canvas"]);
  const typing = useTypingIn(nodeId);
  return (
    <div
      className={cn(
        "relative flex size-full min-h-0 flex-col overflow-hidden rounded-lg border bg-card text-card-foreground shadow-sm",
        selected && "ring-2 ring-primary",
        typing && "ring-2 ring-offset-1",
        className,
      )}
      style={typing ? { ["--tw-ring-color" as string]: typing.color } : undefined}
    >
      {children}
      {typing ? (
        <span className="absolute top-1 right-1 rounded bg-background/90 px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {t("node.typing", { name: typing.name })}
        </span>
      ) : null}
      <NodeHandles editable={editable} />
    </div>
  );
}

/** A node's title line: a small icon and what it is, above its content. */
export function NodeTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1.5 border-b px-2.5 py-1.5 text-xs font-medium text-muted-foreground">
      <span aria-hidden="true" className="shrink-0">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </div>
  );
}

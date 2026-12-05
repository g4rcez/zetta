import { ActionHint } from "@/components/action-hint";
import { Link } from "@tanstack/react-router";
import {
  ArrowsOutSimpleIcon,
  CaretDownIcon,
  CaretUpIcon,
  LinkSimpleIcon,
  XIcon,
} from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import type { KeyboardEvent } from "react";
import { toast } from "@/lib/notify";
import { Modal } from "@g4rcez/components/modal";
import { Button, DRAWER_FLUSH } from "@/components/ui";
import { useMedia } from "@/lib/use-media";
import { useTranslation } from "@/i18n";
import { StatusIcon } from "./task-badges";
import { TaskDetail } from "./task-page";
import type { Task, TaskSummary } from "./tasks-api";

const iconButton =
  "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40";

export type PeekProps = {
  /** The id in the URL. */
  taskId: string;
  /** The tasks the board has loaded, in the order they show, for "N of M" and the up and down buttons. */
  tasks: TaskSummary[];
  /** The M of "N of M": the tasks that pass the filters, loaded or not. */
  total: number;
  knownLabels: string[];
  onOpen: (id: string) => void;
  onClose: () => void;
  onChange: (task: Task) => void;
  onDeleted: (id: string) => void;
};

/** Escape closes the panel, unless it is already doing something with that key (a menu, a text field). */
const closesPanel = (e: KeyboardEvent) =>
  e.key === "Escape" &&
  !e.defaultPrevented &&
  !(e.target as HTMLElement).closest(
    "input, textarea, [contenteditable], [role=menu], [role=listbox], [role=dialog]",
  );

function PeekPanel({
  taskId,
  tasks,
  total,
  knownLabels,
  onOpen,
  onClose,
  onChange,
  onDeleted,
}: PeekProps) {
  const { t } = useTranslation(["tasks", "common"]);
  const index = tasks.findIndex((task) => task.id === taskId);
  const current = tasks[index];
  const previous = tasks[index - 1];
  const next = tasks[index + 1];
  const copyLink = () =>
    navigator.clipboard.writeText(`${window.location.origin}/tasks/${taskId}`).then(
      () => void toast.success(t("peek.linkCopied")),
      () => void toast.error(t("peek.linkNotCopied")),
    );

  return (
    <section
      aria-label={t("peek.details")}
      onKeyDown={(e) => closesPanel(e) && onClose()}
      className="flex min-h-0 flex-1 flex-col"
    >
      <header className="flex items-center gap-1 border-b px-3 py-2">
        {current && <StatusIcon status={current.status} />}
        {current && (
          <span className="ml-1 text-sm text-muted-foreground tabular-nums">
            {t("peek.position", { index: index + 1, total })}
          </span>
        )}
        <ActionHint label={t("peek.previous")}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("peek.previous")}
            disabled={!previous}
            onClick={() => previous && onOpen(previous.id)}
            className="ml-1"
          >
            <CaretUpIcon aria-hidden className="size-4" />
          </Button>
        </ActionHint>
        <ActionHint label={t("peek.next")}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("peek.next")}
            disabled={!next}
            onClick={() => next && onOpen(next.id)}
          >
            <CaretDownIcon aria-hidden className="size-4" />
          </Button>
        </ActionHint>
        <span className="ml-auto" />
        <ActionHint label={t("peek.openAsPage")}>
          <Link
            to="/tasks/$taskId"
            params={{ taskId }}
            aria-label={t("peek.openAsPage")}

            className={iconButton}
          >
            <ArrowsOutSimpleIcon aria-hidden className="size-4" />
          </Link>
        </ActionHint>
        <ActionHint label={t("peek.copyLink")}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("peek.copyLink")}

            onClick={() => void copyLink()}
          >
            <LinkSimpleIcon aria-hidden className="size-4" />
          </Button>
        </ActionHint>
        <ActionHint label={t("common:close")}>
          <Button variant="ghost" size="icon" aria-label={t("common:close")} onClick={onClose}>
            <XIcon aria-hidden className="size-4" />
          </Button>
        </ActionHint>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {/* `key` gives each task its own state, so the thread of the last task never shows on the next. */}
        <TaskDetail
          key={taskId}
          id={taskId}
          variant="peek"
          initial={current}
          knownLabels={knownLabels}
          onChange={onChange}
          onDeleted={() => onDeleted(taskId)}
        />
      </div>
    </section>
  );
}

/** The task open on the board. A pane beside the board on wide screens, so the board stays usable; a sheet on narrow ones. */
export function TaskPeek(props: PeekProps) {
  const desktop = useMedia("(min-width: 1024px)");
  const reduceMotion = useReducedMotion();
  const { t } = useTranslation(["tasks"]);
  if (!desktop) {
    return (
      <Modal
        type="drawer"
        forceType
        open
        onChange={(open) => !open && props.onClose()}
        ariaTitle={t("peek.details")}
        closable={false}
        resizer={false}
        overlayClickClose
        className={`${DRAWER_FLUSH} [--var-modal-drawer-max-inline-size:100vw]`}
        bodyClassName="flex w-[75vw] flex-col sm:w-sm"
      >
        <PeekPanel {...props} />
      </Modal>
    );
  }
  return (
    <aside className="flex min-h-0 w-[min(52rem,55vw)] shrink-0 flex-col border-l">
      {/* DESIGN.md "Motion": panels arrive in 200ms; with reduced motion they just appear. */}
      <motion.div
        initial={reduceMotion ? false : { opacity: 0, x: 8 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <PeekPanel {...props} />
      </motion.div>
    </aside>
  );
}

import { Dropdown } from "@g4rcez/components/dropdown";
import { Menu, MenuItem } from "@g4rcez/components/menu";
import {
  CellSignalHighIcon,
  CheckIcon,
  FunnelIcon,
  MagnifyingGlassIcon,
  RobotIcon,
  TagIcon,
  UserCircleDashedIcon,
  UserCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { BotAvatar } from "@/components/bot-avatar";
import { BotIdentity } from "@/components/bot-identity";
import { Button, Checkbox, Input } from "@/components/ui";
import { ActionHint } from "@/components/action-hint";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import type { Bot } from "../chat/chat-client";
import { LabelChip, PriorityIcon, StatusIcon } from "./task-badges";
import {
  activeCount,
  ANY_BOT,
  DEFAULT_STATE,
  FOR_ME,
  NO_BOT,
  SORT_OPTIONS,
  STAGE_OPTIONS,
  THREAD_OPTIONS,
  WINDOW_OPTIONS,
  type GroupBy,
  type TaskState,
  NO_PROJECT,
} from "./task-filters";
import { TASK_COLUMNS, TASK_PRIORITIES } from "./tasks-api";

const toggle = <T,>(list: T[], item: T, on: boolean) =>
  on ? [...list, item] : list.filter((x) => x !== item);

/** Buttons that act as one choice. Used for the board/list and the group-by toggles. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; icon?: ReactNode }[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-muted/60 p-0.5"
    >
      {options.map((o) => (
        <Button
          key={o.value}
          type="button"
          size="sm"
          variant={o.value === value ? "secondary" : "ghost"}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {o.label}
        </Button>
      ))}
    </div>
  );
}

/**
 * A chip that opens a panel of checkboxes. `Dropdown` renders its own `<button>`, so a `Button` as trigger would nest two
 * buttons: the chip gets the library's button classes instead. A chip with nothing chosen has a dashed border.
 */
function ChipPanel({
  icon,
  label,
  hint,
  count,
  children,
}: {
  icon: ReactNode;
  label: string;
  /** The panel's accessible name: "Filter by priority". */
  hint: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <Dropdown
      aria-label={hint}
      buttonProps={{
        className: `__button __button--size-small __button--rounded-default ${count > 0 ? "__button--theme-muted" : "__button--theme-neutral border-dashed"}`,
      }}
      trigger={
        <>
          {icon}
          {label}
          {count > 0 && (
            <span className="rounded bg-foreground/10 px-1.5 text-xs tabular-nums">{count}</span>
          )}
        </>
      }
    >
      <div className="flex min-w-48 flex-col gap-2">{children}</div>
    </Dropdown>
  );
}

function Option<T>({
  list,
  value,
  onChange,
  children,
}: {
  list: T[];
  value: T;
  onChange: (next: T[]) => void;
  children: ReactNode;
}) {
  return (
    <Checkbox
      size="small"
      checked={list.includes(value)}
      onChange={(e) => onChange(toggle(list, value, e.target.checked))}
    >
      <span className="inline-flex items-center gap-2">{children}</span>
    </Checkbox>
  );
}

/** A submenu of single choices. Picking one closes the menu. */
function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <Menu label={label} hover={false}>
      {options.map((o) => (
        <MenuItem
          key={o.value}
          title={o.label}
          Right={o.value === value ? CheckIcon : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </MenuItem>
      ))}
    </Menu>
  );
}

const NO_PROJECTS: { id: string; name: string }[] = [];

export const GROUP_OPTIONS = [
  { value: "status", labelKey: "tasks:group.status" },
  { value: "assignee", labelKey: "tasks:group.assignee" },
] as const satisfies readonly { value: GroupBy; labelKey: string }[];

/** One avatar of the assignee row. The popover (hover or keyboard focus) names it and says who it is; the avatar alone does not. */
function AssigneeAvatar({
  id,
  name,
  detail,
  face,
  selected,
  onChange,
}: {
  id: string;
  name: string;
  detail: string;
  face: ReactNode;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const on = selected.includes(id);
  return (
    <ActionHint
      label={
        <span className="flex flex-col items-start gap-0.5">
          <span className="font-medium">{name}</span>
          <span className="opacity-70">{detail}</span>
        </span>
      }
    >
      <Button
        type="button"
        variant="ghost"
        aria-label={name}
        aria-pressed={on}
        onClick={() => onChange(toggle(selected, id, !on))}
        className={`!h-8 !w-8 !min-w-0 !p-0 ${on ? "ring-2 ring-foreground" : selected.length > 0 ? "opacity-50 hover:opacity-100" : ""}`}
      >
        {face}
      </Button>
    </ActionHint>
  );
}

/** The avatar row filters by any bot, by one bot, by the tasks nobody owns, and by the tasks a bot asked of the viewer. */
function AssigneeRow({
  bots,
  selected,
  onChange,
}: {
  bots: Bot[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation(["tasks"]);
  return (
    <div
      role="group"
      aria-label={t("filters.byAssignee")}
      className="flex flex-wrap items-center gap-1"
    >
      <AssigneeAvatar
        id={FOR_ME}
        name={t("filters.forMe")}
        detail={t("filters.forMeDetail")}
        face={<UserCircleIcon aria-hidden className="size-6 text-foreground" />}
        selected={selected}
        onChange={onChange}
      />
      <AssigneeAvatar
        id={ANY_BOT}
        name={t("filters.allBots")}
        detail={t("filters.allBotsDetail")}
        face={<RobotIcon aria-hidden className="size-6 text-foreground" />}
        selected={selected}
        onChange={onChange}
      />
      {bots.map((b) => (
        <AssigneeAvatar
          key={b.id}
          id={b.id}
          name={b.name}
          detail={shownBotRole(b)}
          face={<BotAvatar bot={b} size={24} square />}
          selected={selected}
          onChange={onChange}
        />
      ))}
      <AssigneeAvatar
        id={NO_BOT}
        name={t("filters.unassigned")}
        detail={t("filters.unassignedDetail")}
        face={<UserCircleDashedIcon aria-hidden className="size-6 text-muted-foreground" />}
        selected={selected}
        onChange={onChange}
      />
      {/* The hint above only opens on hover or focus: the bots being filtered stay named, with what each one is for, in plain sight. */}
      {bots
        .filter((b) => selected.includes(b.id))
        .map((b) => (
          <BotIdentity
            key={b.id}
            bot={b}
            size={20}
            sub={shownBotRole(b)}
            className="ml-2 max-w-48 flex-none"
          />
        ))}
    </div>
  );
}

export function TaskFilterBar({
  state,
  onChange,
  bots,
  labels,
  projects = NO_PROJECTS,
  projectPages,
  botPages,
}: {
  state: TaskState;
  onChange: (next: TaskState) => void;
  /** The bots the avatar row offers: loaded pages and the ones being filtered. */
  bots: Bot[];
  /** The search and "load more" of those bots, when there are more than one page. */
  botPages?: ReactNode;
  /** Every label in use, for the label panel. */
  labels: string[];
  /** The person's projects, for the project choice: loaded pages and the one being filtered. */
  projects?: { id: string; name: string }[];
  /** The search and "load more" of those projects, when there are more than one page. */
  projectPages?: ReactNode;
}) {
  const { t } = useTranslation(["tasks"]);
  const windows = WINDOW_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }));
  const set = (patch: Partial<TaskState>) => onChange({ ...state, ...patch });
  const active = activeCount(state);
  const clear = () =>
    onChange({ ...DEFAULT_STATE, view: state.view, groupBy: state.groupBy, task: state.task });
  // Labels that were picked but no task uses any more still show, so they can be unpicked.
  const labelOptions = [...new Set([...labels, ...state.labels])].sort();

  return (
    <div
      role="search"
      aria-label={t("filters.region")}
      className="flex flex-wrap items-center gap-2"
    >
      <Segmented
        label={t("filters.stage")}
        value={state.stage}
        options={STAGE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
        onChange={(stage) => set({ stage })}
      />
      <AssigneeRow bots={bots} selected={state.botIds} onChange={(botIds) => set({ botIds })} />
      {botPages}
      <ChipPanel
        icon={<TagIcon aria-hidden className="size-4" />}
        label={t("filters.label")}
        hint={t("filters.byLabel")}
        count={state.labels.length}
      >
        {labelOptions.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("filters.noLabels")}</p>
        )}
        {labelOptions.map((l) => (
          <Option key={l} list={state.labels} value={l} onChange={(next) => set({ labels: next })}>
            <LabelChip label={l} />
          </Option>
        ))}
      </ChipPanel>
      <ChipPanel
        icon={<CellSignalHighIcon aria-hidden className="size-4" />}
        label={t("filters.priority")}
        hint={t("filters.byPriority")}
        count={state.priorities.length}
      >
        {TASK_PRIORITIES.map((p) => (
          <Option
            key={p.priority}
            list={state.priorities}
            value={p.priority}
            onChange={(next) => set({ priorities: next })}
          >
            <PriorityIcon priority={p.priority} />
            {t(p.labelKey)}
          </Option>
        ))}
      </ChipPanel>
      <ChipPanel
        icon={<StatusIcon status="in_progress" />}
        label={t("filters.status")}
        hint={t("filters.byStatus")}
        count={state.statuses.length}
      >
        {TASK_COLUMNS.map((c) => (
          <Option
            key={c.status}
            list={state.statuses}
            value={c.status}
            onChange={(next) => set({ statuses: next })}
          >
            <StatusIcon status={c.status} />
            {t(c.labelKey)}
          </Option>
        ))}
      </ChipPanel>
      <Menu
        asChild
        hover={false}
        title={t("filters.more")}
        label={
          <Button type="button" size="sm" variant="outline">
            <FunnelIcon aria-hidden className="size-4" />
            {t("filters.filter")}
          </Button>
        }
      >
        <Choice
          label={t("filters.project")}
          value={state.project}
          options={[
            { value: "", label: t("filters.anyProject") },
            { value: NO_PROJECT, label: t("filters.noProject") },
            ...projects.map((p) => ({ value: p.id, label: p.name })),
          ]}
          onChange={(project) => set({ project })}
        />
        {projectPages}
        <Choice
          label={t("filters.thread")}
          value={state.thread}
          options={THREAD_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          onChange={(thread) => set({ thread })}
        />
        <Choice
          label={t("filters.updated")}
          value={state.updated}
          options={windows}
          onChange={(updated) => set({ updated })}
        />
        <Choice
          label={t("filters.created")}
          value={state.created}
          options={windows}
          onChange={(created) => set({ created })}
        />
        <Choice
          label={t("filters.sort")}
          value={state.sort}
          options={SORT_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          onChange={(sort) => set({ sort })}
        />
      </Menu>
      <Input
        hiddenLabel
        title={t("filters.search")}
        size="small"
        type="search"
        placeholder={t("filters.searchPlaceholder")}
        value={state.query}
        maxLength={200}
        container="w-48 max-w-full"
        left={
          <MagnifyingGlassIcon aria-hidden="true" size={16} className="text-muted-foreground" />
        }
        onChange={(e) => set({ query: e.target.value })}
      />
      {(active > 0 || state.sort !== DEFAULT_STATE.sort) && (
        // No hint: it shows the text Clear.
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t("filters.clearFilters")}
          onClick={clear}
        >
          <XIcon /> {active > 0 ? t("filters.clearActive", { active }) : t("filters.clear")}
        </Button>
      )}
    </div>
  );
}

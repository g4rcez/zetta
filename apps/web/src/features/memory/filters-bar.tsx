import { FunnelSimpleIcon, MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState, type ReactNode } from "react";

import { SearchBotSelect } from "@/components/bot-picker-pages";
import { Drawer } from "@/components/drawer";
import { Button } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";
import { field } from "../shared/ui";
import {
  BOT_ACCESS_KEY,
  STATUS_KEY,
  TYPE_KEY,
  type Bot,
  type BotAccess,
  type Status,
  type ProjectName,
  type TeamName,
  type MemoryType,
} from "./memory-api";
import { SORTS, SINCE, type MemoryFilter, type MemorySearch } from "./memory-filters";

const SORT_KEY = {
  relevance: "memory:filters.sort.relevance",
  updated: "memory:filters.sort.updated",
  created: "memory:filters.sort.created",
  score: "memory:filters.sort.score",
  title: "memory:filters.sort.title",
} as const;
// The component library sets `input, select { font-size: 16px }` outside any layer, so only an important utility keeps these at 14px.
const control = cn(field, "h-8 py-0 text-sm!");

function Chip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
        pressed
          ? "border-primary bg-primary/10 text-primary"
          : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Facet({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

const toggle = <T extends string>(list: readonly T[], value: T) =>
  (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]).join(",") ||
  undefined;

const ACCESS_KEY = {
  own: "memory:filters.access.own",
  shared: "memory:filters.access.shared",
} as const;
const AUTHOR_KEY = {
  user: "memory:filters.author.user",
  bot: "memory:filters.author.bot",
  system: "memory:filters.author.system",
} as const;

type Applied = { key: string; label: string; patch: Record<string, unknown> };

/** One entry per value set in the address, so each can be taken off alone. */
function appliedFilters(
  f: MemoryFilter,
  bots: Bot[] | undefined,
  teams: TeamName[] | undefined,
  projects: ProjectName[] | undefined,
) {
  const bot = (id: string) =>
    bots?.find((b) => b.id === id)?.name ?? translate("memory:general.aBot");
  const out: Applied[] = [
    ...f.types.map((type) => ({
      key: `type:${type}`,
      label: translate("memory:filters.applied.type", { value: translate(TYPE_KEY[type]) }),
      patch: { type: toggle(f.types, type) },
    })),
    ...f.statuses.map((s) => ({
      key: `status:${s}`,
      label: translate("memory:filters.applied.status", { value: translate(STATUS_KEY[s]) }),
      patch: { status: toggle(f.statuses, s) },
    })),
    ...f.botAccess.map((a) => ({
      key: `botAccess:${a}`,
      label: translate("memory:filters.applied.botAccess", {
        value: translate(BOT_ACCESS_KEY[a]).toLowerCase(),
      }),
      patch: { botAccess: toggle(f.botAccess, a) },
    })),
    ...f.tags.map((tag) => ({
      key: `tag:${tag}`,
      label: translate("memory:filters.applied.tag", { tag }),
      patch: { tag: toggle(f.tags, tag) },
    })),
  ];
  if (f.access)
    out.push({
      key: "access",
      label: translate("memory:filters.applied.access", {
        value: translate(ACCESS_KEY[f.access]),
      }),
      patch: { access: undefined },
    });
  if (f.by)
    out.push({
      key: "by",
      label: translate("memory:filters.applied.by", { value: translate(AUTHOR_KEY[f.by]) }),
      patch: { by: undefined, bot: undefined },
    });
  if (f.bot)
    out.push({
      key: "bot",
      label: translate("memory:filters.applied.bot", { name: bot(f.bot) }),
      patch: { bot: undefined },
    });
  if (f.createdBy)
    out.push({
      key: "createdBy",
      label: translate("memory:filters.applied.createdBy", { name: bot(f.createdBy) }),
      patch: { createdBy: undefined },
    });
  if (f.team)
    out.push({
      key: "team",
      label: translate("memory:filters.applied.team", {
        name: teams?.find((x) => x.id === f.team)?.name ?? translate("memory:filters.aTeam"),
      }),
      patch: { team: undefined },
    });
  if (f.project)
    out.push({
      key: "project",
      label: translate("memory:filters.applied.project", {
        name:
          projects?.find((p) => p.id === f.project)?.name ?? translate("memory:filters.aProject"),
      }),
      patch: { project: undefined },
    });
  if (f.since)
    out.push({
      key: "since",
      label: translate("memory:filters.applied.since", { days: SINCE[f.since] }),
      patch: { since: undefined },
    });
  if (f.min !== undefined || f.max !== undefined)
    out.push({
      key: "score",
      label: translate("memory:filters.applied.score", { min: f.min ?? 0, max: f.max ?? 100 }),
      patch: { min: undefined, max: undefined },
    });
  return out;
}

/** The search box, sort and a Filters button. Every other facet lives in a drawer; what is set shows as removable chips. The address holds the state, so a filtered list can be shared and reloaded. */
export function FiltersBar({
  search,
  filter,
  set,
  clear,
  active,
  tags,
  bots,
  teams,
  teamPicker,
  projects,
  projectPicker,
  shown,
  total,
}: {
  search: MemorySearch;
  filter: MemoryFilter;
  set: (next: Record<string, unknown>) => void;
  clear: () => void;
  active: number;
  tags: { tag: string; count: number }[];
  bots: Bot[] | undefined;
  teams: TeamName[] | undefined;
  /** What goes under the team filter when the teams do not fit one page: a search and the next page. */
  teamPicker?: ReactNode;
  projects?: ProjectName[] | undefined;
  /** What goes under the project filter, like `teamPicker`. */
  projectPicker?: ReactNode;
  shown: number;
  total: number | undefined;
}) {
  const { t } = useTranslation(["memory"]);
  const [text, setText] = useState(search.q ?? "");
  const [open, setOpen] = useState(false);
  // The text reaches the address after a pause, so typing does not rewrite history on every key.
  useEffect(() => {
    if (text === (search.q ?? "")) return;
    const id = setTimeout(() => set({ q: text }), 250);
    return () => clearTimeout(id);
  }, [text, search.q, set]);
  useEffect(() => setText(search.q ?? ""), [search.q]);
  const applied = appliedFilters(filter, bots, teams, projects);
  return (
    <section aria-label={t("filters.title")} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-60 flex-1 sm:max-w-xs">
          <MagnifyingGlassIcon
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            name="q"
            aria-label={t("filters.find")}
            placeholder={t("filters.findPlaceholder")}
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
            className={cn(control, "pl-9")}
          />
        </div>
        <select
          aria-label={t("filters.sortBy")}
          name="sort"
          value={filter.sort}
          onChange={(e) => set({ sort: e.target.value })}
          className={cn(control, "w-auto")}
        >
          {SORTS.filter((s) => s !== "relevance" || search.q).map((s) => (
            <option key={s} value={s}>
              {t("filters.sortOption", { label: t(SORT_KEY[s]) })}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className={cn(
            control,
            "inline-flex w-auto cursor-pointer items-center gap-2 font-medium hover:bg-accent",
          )}
        >
          <FunnelSimpleIcon aria-hidden="true" className="size-4" />
          {t("filters.title")}
          {active > 0 && (
            <span className="rounded-sm bg-primary px-1.5 text-xs tabular-nums text-primary-foreground">
              {active}
              <span className="sr-only">{t("filters.active", { count: active })}</span>
            </span>
          )}
        </button>
        <p
          role="status"
          aria-live="polite"
          className="ml-auto text-sm tabular-nums text-muted-foreground"
        >
          {total === undefined
            ? ""
            : shown === total
              ? t("filters.items", { count: total })
              : t("filters.shownOfTotal", { shown, count: total })}
        </p>
      </div>
      {applied.length > 0 && (
        <ul aria-label={t("filters.activeList")} className="flex flex-wrap items-center gap-1.5">
          {applied.map((a) => (
            <li key={a.key}>
              {/* No hint: it shows the filter label. */}
              <button
                type="button"
                aria-label={t("filters.removeFilter", { label: a.label })}
                onClick={() => set(a.patch)}
                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {a.label}
                <XIcon aria-hidden="true" className="size-3" />
              </button>
            </li>
          ))}
          <li>
            <Button size="xs" variant="ghost" onClick={clear}>
              {t("filters.clearAll")}
            </Button>
          </li>
        </ul>
      )}
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title={t("filters.title")}
        footer={
          <div className="flex items-center justify-between gap-2">
            {active > 0 ? (
              <Button variant="ghost" onClick={clear}>
                {t("filters.clearAll")}
              </Button>
            ) : (
              <span />
            )}
            <Button onClick={() => setOpen(false)}>{t("filters.show", { count: shown })}</Button>
          </div>
        }
      >
        <div className="space-y-5">
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-muted-foreground">
              {t("filters.status")}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(STATUS_KEY) as Status[]).map((s) => (
                <Chip
                  key={s}
                  pressed={filter.statuses.includes(s)}
                  onClick={() => set({ status: toggle(filter.statuses, s) })}
                >
                  {t(STATUS_KEY[s])}
                </Chip>
              ))}
            </div>
          </fieldset>
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-muted-foreground">
              {t("general.whoCanRead")}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(TYPE_KEY) as MemoryType[]).map((type) => (
                <Chip
                  key={type}
                  pressed={filter.types.includes(type)}
                  onClick={() => set({ type: toggle(filter.types, type) })}
                >
                  {t(TYPE_KEY[type])}
                </Chip>
              ))}
            </div>
          </fieldset>
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-muted-foreground">
              {t("general.botsCan")}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(BOT_ACCESS_KEY) as BotAccess[]).map((a) => (
                <Chip
                  key={a}
                  pressed={filter.botAccess.includes(a)}
                  onClick={() => set({ botAccess: toggle(filter.botAccess, a) })}
                >
                  {t(BOT_ACCESS_KEY[a])}
                </Chip>
              ))}
            </div>
          </fieldset>
          <Facet label={t("filters.whose")}>
            <select
              name="access"
              value={filter.access ?? ""}
              onChange={(e) => set({ access: e.target.value })}
              className={control}
            >
              <option value="">{t("filters.mineAndShared")}</option>
              <option value="own">{t("filters.access.own")}</option>
              <option value="shared">{t("filters.access.shared")}</option>
            </select>
          </Facet>
          <Facet label={t("filters.lastWrittenBy")}>
            <select
              name="by"
              value={filter.by ?? ""}
              onChange={(e) => set({ by: e.target.value, bot: undefined })}
              className={control}
            >
              <option value="">{t("filters.anyone")}</option>
              <option value="user">{t("filters.author.user")}</option>
              <option value="bot">{t("filters.author.bot")}</option>
              <option value="system">{t("filters.author.system")}</option>
            </select>
          </Facet>
          {filter.by === "bot" && (
            <SearchBotSelect
              label={t("filters.whichBot")}
              name="bot"
              placeholder={t("filters.anyBot")}
              value={filter.bot ?? ""}
              onChange={(botId) => set({ bot: botId })}
            />
          )}
          <SearchBotSelect
            label={t("filters.createdBy")}
            name="createdBy"
            placeholder={t("filters.anyone")}
            value={filter.createdBy ?? ""}
            onChange={(botId) => set({ createdBy: botId })}
          />
          <Facet label={t("filters.team")}>
            <select
              name="team"
              value={filter.team ?? ""}
              onChange={(e) => set({ team: e.target.value })}
              className={control}
            >
              <option value="">{t("filters.anyTeam")}</option>
              {(teams ?? []).map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </select>
          </Facet>
          {teamPicker}
          <Facet label={t("filters.project")}>
            <select
              name="project"
              value={filter.project ?? ""}
              onChange={(e) => set({ project: e.target.value })}
              className={control}
            >
              <option value="">{t("filters.anyProject")}</option>
              {(projects ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Facet>
          {projectPicker}
          <Facet label={t("filters.updated")}>
            <select
              name="since"
              value={filter.since ?? ""}
              onChange={(e) => set({ since: e.target.value })}
              className={control}
            >
              <option value="">{t("filters.anyTime")}</option>
              {(Object.keys(SINCE) as (keyof typeof SINCE)[]).map((k) => (
                <option key={k} value={k}>
                  {t("filters.lastDays", { days: SINCE[k] })}
                </option>
              ))}
            </select>
          </Facet>
          <div className="grid grid-cols-2 gap-3">
            <Facet label={t("filters.scoreFrom")}>
              <input
                type="number"
                min={0}
                max={100}
                name="min"
                placeholder="0"
                value={filter.min ?? ""}
                onChange={(e) => set({ min: e.currentTarget.value })}
                className={control}
              />
            </Facet>
            <Facet label={t("filters.scoreTo")}>
              <input
                type="number"
                min={0}
                max={100}
                name="max"
                placeholder="100"
                value={filter.max ?? ""}
                onChange={(e) => set({ max: e.currentTarget.value })}
                className={control}
              />
            </Facet>
          </div>
          {tags.length > 0 && (
            <fieldset className="space-y-1.5">
              <legend className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
                {t("filters.tags")}
                {filter.tags.length > 1 && (
                  <Chip
                    pressed={filter.tagMode === "all"}
                    onClick={() => set({ tagMode: filter.tagMode === "all" ? undefined : "all" })}
                  >
                    {t("filters.mustHaveAll")}
                  </Chip>
                )}
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {tags.map(({ tag, count }) => (
                  <Chip
                    key={tag}
                    pressed={filter.tags.includes(tag)}
                    onClick={() => set({ tag: toggle(filter.tags, tag) })}
                  >
                    {tag} <span className="font-normal tabular-nums">{count}</span>
                  </Chip>
                ))}
              </div>
            </fieldset>
          )}
        </div>
      </Drawer>
    </section>
  );
}

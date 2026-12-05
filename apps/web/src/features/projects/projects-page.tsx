import { Alert } from "@g4rcez/components/alert";
import { FolderSimpleIcon, PlusIcon } from "@phosphor-icons/react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";

import { LoadMore } from "@/components/load-more";
import { Button, Input } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage, type Bot } from "../chat/chat-client";
import { useBotsById } from "../chat/use-bots";
import { useDebounced } from "../search/use-debounced";
import { Empty, Loading, list as listStyle, listItem } from "../shared/ui";
import { LabelChip } from "../tasks/task-badges";
import { Faces, HealthBadge, ProjectProgress } from "./project-bits";
import {
  toProjectSearch,
  toProjectState,
  type ProjectSearch,
  type ProjectShow,
} from "./project-filters";
import { projectsQueries, type Project, type Unfiled } from "./projects-api";

const SHOWS = [
  { show: "current", labelKey: "projects:list.current" },
  { show: "done", labelKey: "projects:list.done" },
  { show: "archived", labelKey: "projects:list.archived" },
  { show: "all", labelKey: "projects:list.all" },
] as const satisfies readonly { show: ProjectShow; labelKey: string }[];

/**
 * Every project the person owns or works on, with where each one stands. What needs them comes first. The work that is in no project has
 * its own row at the end, so this page never hides anything.
 */
export function ProjectsPage({
  search,
  onSearch,
}: {
  search: ProjectSearch;
  onSearch: (next: ProjectSearch, opts?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation(["projects"]);
  const navigate = useNavigate();
  const state = toProjectState(search);
  // The server filters and orders; what is typed waits for a pause before it asks.
  const q = useDebounced(state.query.trim(), 250);
  const list = useInfiniteQuery({
    ...projectsQueries.list({
      show: state.show,
      q: q || undefined,
      label: state.label || undefined,
      sort: "health",
    }),
    placeholderData: keepPreviousData,
  });
  // Whether there is any project at all, and every label in use: neither follows the filters.
  const summary = useQuery(projectsQueries.summary());
  const shown = flatItems(list.data);
  const unfiled = list.data?.pages[0]?.unfiled;
  const error = list.error ?? summary.error;
  const isPending = list.isPending || summary.isPending;
  // The bots the projects name, read by id for their pictures.
  const bots = useBotsById(shown.flatMap((p) => p.bots.map((b) => b.id))).byId;
  const labels = summary.data?.labels ?? [];
  const set = (patch: Partial<typeof state>, opts?: { replace?: boolean }) =>
    onSearch(toProjectSearch({ ...state, ...patch }), opts);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl min-w-0 space-y-6 p-4 md:p-8">
        <header className="flex items-start gap-3 border-b pb-5">
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
          >
            <FolderSimpleIcon className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-2xl text-balance">{t("title")}</h1>
            <p className="text-sm text-pretty text-muted-foreground">{t("list.intro")}</p>
          </div>
          <Button
            size="sm"
            className="shrink-0"
            onClick={() => void navigate({ to: "/projects/new" })}
          >
            <PlusIcon aria-hidden="true" className="size-4" />
            {t("list.new")}
          </Button>
        </header>
        {error && <Alert theme="danger">{errorMessage(error)}</Alert>}
        {isPending ? (
          <Loading />
        ) : !summary.data?.total ? (
          <FirstProject unfiled={unfiled} onCreate={() => void navigate({ to: "/projects/new" })} />
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Input
                type="search"
                title={t("list.find")}
                hiddenLabel
                placeholder={t("list.find")}
                required={false}
                container="min-w-48 flex-1 sm:max-w-xs"
                value={state.query}
                onChange={(e) => set({ query: e.target.value }, { replace: true })}
              />
              <div role="group" aria-label={t("list.which")} className="flex gap-1">
                {SHOWS.map((s) => (
                  <Button
                    key={s.show}
                    size="sm"
                    variant={state.show === s.show ? "default" : "outline"}
                    aria-pressed={state.show === s.show}
                    onClick={() => set({ show: s.show })}
                  >
                    {t(s.labelKey)}
                  </Button>
                ))}
              </div>
              {labels.length > 0 && (
                <div role="group" aria-label={t("list.label")} className="flex flex-wrap gap-1">
                  {labels.map((l) => (
                    <Button
                      key={l}
                      size="xs"
                      variant={state.label === l ? "secondary" : "ghost"}
                      aria-pressed={state.label === l}
                      onClick={() => set({ label: state.label === l ? "" : l })}
                    >
                      {l}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            {shown.length || list.hasNextPage ? (
              <ul className={listStyle}>
                {shown.map((p) => (
                  <ProjectRow key={p.id} project={p} bots={bots} />
                ))}
                {list.hasNextPage && !list.isPlaceholderData && (
                  <LoadMore
                    as="li"
                    hasMore
                    loading={list.isFetchingNextPage}
                    onMore={() => void list.fetchNextPage()}
                  />
                )}
              </ul>
            ) : (
              <Empty>{t("list.noMatch")}</Empty>
            )}
            <UnfiledRow unfiled={unfiled} />
          </>
        )}
      </div>
    </div>
  );
}

function ProjectRow({ project, bots }: { project: Project; bots: ReadonlyMap<string, Bot> }) {
  return (
    <li className={listItem}>
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        className="-mx-4 -my-3 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className="min-w-0 flex-1 basis-64">
          <span className="flex items-center gap-2">
            <span className="truncate font-medium">{project.name}</span>
            <HealthBadge health={project.health} />
          </span>
          <span className="mt-0.5 block text-pretty text-muted-foreground">
            {project.health.sentence}
          </span>
        </span>
        {project.labels.length > 0 && (
          <span className="flex flex-wrap gap-1">
            {project.labels.map((l) => (
              <LabelChip key={l} label={l} />
            ))}
          </span>
        )}
        <ProjectProgress counts={project.counts} />
        <Faces project={project} bots={bots} />
      </Link>
    </li>
  );
}

/** The work that belongs to no project. It links to the board, filtered to exactly that work. */
function UnfiledRow({ unfiled }: { unfiled: Unfiled | undefined }) {
  const { t } = useTranslation(["projects"]);
  if (!unfiled?.open) return null;
  return (
    <p className="text-sm text-muted-foreground">
      <Trans
        t={t}
        i18nKey="list.unfiled"
        count={unfiled.open}
        components={{
          board: (
            <Link
              to="/tasks"
              search={{ project: "none", stage: "open" }}
              className="font-medium text-foreground underline-offset-4 hover:underline"
            />
          ),
        }}
      />
    </p>
  );
}

function FirstProject({
  unfiled,
  onCreate,
}: {
  unfiled: Unfiled | undefined;
  onCreate: () => void;
}) {
  const { t } = useTranslation(["projects"]);
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-dashed px-4 py-8 text-center">
        <p className="mx-auto max-w-prose text-sm text-pretty text-muted-foreground">
          {t("list.first")}
        </p>
        <Button className="mt-4" onClick={onCreate}>
          {t("list.createFirst")}
        </Button>
      </div>
      <UnfiledRow unfiled={unfiled} />
    </div>
  );
}

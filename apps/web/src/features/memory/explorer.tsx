import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BookOpenTextIcon,
  BrainIcon,
  FilePlusIcon,
  GraphIcon,
  ListIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { lazy, Suspense, useCallback, useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/ui";
import { Drawer } from "@/components/drawer";
import { PageFrame, PageHeader } from "@/components/page-header";
import { LoadMore } from "@/components/load-more";
import { PickerPages } from "@/components/picker-pages";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { Trans, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { CompanyDocs } from "../studio/company-docs";
import { Sources } from "../studio/sources";
import { errorMessage } from "../chat/chat-client";
import { useBots } from "../chat/use-bots";
import { Empty, Loading } from "../shared/ui";
import { Segmented } from "../tasks/task-filter-bar";
import { useProjectPages } from "../projects/use-projects";
import { useTeamPages } from "../teams/use-teams";
import { FiltersBar } from "./filters-bar";
import { Fold } from "./fold";
import { HealthPanel } from "./health-panel";
import { AskBox } from "./ask-box";
import { useMemoryGraph } from "./use-memory-graph";
import { Fields, contentFields, metaFields } from "./item-fields";
import { Results } from "./results";
import { SuggestionsPanel } from "./suggestions-panel";
import { useAction } from "./use-action";
import { useMemorySearch } from "./use-memory-search";
import { call } from "../chat/chat-client";
import { createItem, memoryQueries } from "./memory-api";
import {
  activeCount,
  facetParams,
  filterOf,
  itemOfRow,
  listParams,
  parseMemorySearch,
  sortItems,
  type MemorySearch,
} from "./memory-filters";

const VIEWS = [
  {
    value: "list",
    key: "memory:explorer.list",
    icon: <ListIcon aria-hidden className="size-4" />,
  },
  {
    value: "graph",
    key: "memory:explorer.graph",
    icon: <GraphIcon aria-hidden className="size-4" />,
  },
] as const;

const GraphView = lazy(() => import("./graph-view").then((m) => ({ default: m.GraphView })));

/** The memory as a whole: find items with filters, write a new one, and see what needs work. */
export function MemoryExplorer({ search }: { search: MemorySearch }) {
  const { t } = useTranslation(["memory", "common", "teams", "tasks"]);
  const tf = useTimeFormat();
  const navigate = useNavigate();
  const filter = useMemo(() => filterOf(search), [search]);
  // With a text the server ranks the results; without one it filters and orders the list, a page at a time.
  const found = useMemorySearch(search);
  const listed = useInfiniteQuery({
    ...memoryQueries.list(listParams(search)),
    enabled: !found.active,
    // The list stays on screen while another filter is on its way.
    placeholderData: keepPreviousData,
  });
  const rows = useMemo(
    () => (listed.data ? flatItems(listed.data).map(itemOfRow) : undefined),
    [listed.data],
  );
  // What a page cannot count: every item, the ones that match, and every tag.
  const counts = useQuery({
    ...memoryQueries.summary(facetParams(search)),
    placeholderData: keepPreviousData,
  });
  const failure = listed.error ?? counts.error;
  const error = failure ? errorMessage(failure) : undefined;
  const reload = () => Promise.all([listed.refetch(), counts.refetch()]);
  // Two lists: a search in the filter must not take ticked teams out of the new item's form.
  const [teamQuery, setTeamQuery] = useState("");
  const filterTeams = useTeamPages({ q: teamQuery }, [search.team]);
  const formTeams = useTeamPages();
  // The first page of bots and the ones the items and the filters name, read by id when no page holds them.
  const botList = useBots([
    search.bot,
    search.createdBy,
    ...(rows?.flatMap((i) => [i.botId, i.authorBotId]) ?? []),
  ]);
  const bots = botList.listed ? botList.bots : undefined;
  // Two lists, like the teams: a search in the filter leaves the form's ticks alone.
  const filterProjects = useProjectPages([search.project]);
  const formProjects = useProjectPages();
  const listFailure =
    botList.error ??
    formTeams.error ??
    filterTeams.error ??
    formProjects.error ??
    filterProjects.error;
  // CompanyDocs and Sources report their own load errors here.
  const [panelError, setListError] = useState<string>();
  const listError = panelError ?? (listFailure ? errorMessage(listFailure) : undefined);
  const [creating, setCreating] = useState(search.create !== undefined);
  const shown = useMemo(() => {
    if (!found.active) return rows;
    return found.items && !found.loading ? sortItems(found.items, filter.sort) : undefined;
  }, [found.active, found.items, found.loading, rows, filter]);
  /** How many match the filters: the loaded rows are only the first of them. */
  const matching = found.active ? shown?.length : counts.data?.matching;
  const total = found.active ? shown?.length : counts.data?.total;
  const graphOn = search.view === "graph";
  const graph = useMemoryGraph(graphOn);
  const hits = useMemo(
    () =>
      found.active && found.items && !found.loading
        ? new Set(found.items.map((i) => i.id))
        : undefined,
    [found.active, found.items, found.loading],
  );
  const active = activeCount(filter);

  const go = useCallback(
    (next: MemorySearch) => void navigate({ to: "/memory", search: next as never, replace: true }),
    [navigate],
  );
  // `parseMemorySearch` keeps only valid values, so a facet set to "" or undefined leaves the address.
  const set = useCallback(
    (next: Record<string, unknown>) => go(parseMemorySearch({ ...search, ...next })),
    [go, search],
  );
  const clear = () => go(parseMemorySearch({ q: search.q, sort: search.sort, view: search.view }));
  const closeCreate = () => {
    setCreating(false);
    if (search.create !== undefined) set({ create: undefined });
  };

  const { run, feedback } = useAction();
  /** Creates the conventions item from the default text when there is none, then opens it: it tells bots how the memory is organized. */
  const openConventions = () =>
    void run(async () => {
      const r = await call<{ slug: string }>("/api/memory-conventions", "POST", {});
      await navigate({ to: "/memory/$slug", params: { slug: r.slug } });
    }, "");
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { ...contentFields(f), ...metaFields(f) };
    void run(async () => {
      await createItem(body);
      setCreating(false);
      set({ create: undefined });
    }, t("general.saved"));
  };

  return (
    <>
      <PageFrame>
        <PageHeader
          icon={BrainIcon}
          title={t("general.title")}
          lede={t("explorer.lede")}
          actions={
            <>
              <Segmented
                label={t("explorer.view")}
                value={search.view ?? "list"}
                options={VIEWS.map(({ value, key, icon }) => ({ value, label: t(key), icon }))}
                onChange={(v) => set({ view: v === "graph" ? "graph" : undefined, dim: undefined })}
              />
              <Button variant="outline" onClick={() => void navigate({ to: "/memory-add" })}>
                <FilePlusIcon aria-hidden="true" />
                {t("explorer.addSource")}
              </Button>
              <Button variant="outline" onClick={openConventions}>
                <BookOpenTextIcon aria-hidden="true" />
                {t("explorer.conventions")}
              </Button>
              <Button onClick={() => setCreating(true)}>
                <PlusIcon aria-hidden="true" />
                {t("explorer.newItem")}
              </Button>
            </>
          }
        />
        <div className="space-y-3">
          <HealthPanel />
          <Fold title={t("explorer.connectedSources")}>
            <p className="text-sm text-muted-foreground">{t("explorer.connectedSourcesHint")}</p>
            <CompanyDocs onError={setListError} />
            <Sources onError={setListError} />
          </Fold>
        </div>
        <AskBox
          scope={
            (active > 0 || search.q) && shown?.length
              ? { ids: shown.map((i) => i.id), label: t("explorer.onlyListed") }
              : undefined
          }
        />
        <div className="min-w-0 space-y-4">
          <FiltersBar
            search={search}
            filter={filter}
            set={set}
            clear={clear}
            active={active}
            tags={counts.data?.tags ?? []}
            bots={bots}
            teams={filterTeams.teams}
            teamPicker={
              <PickerPages
                label={t("teams:picker.search")}
                q={teamQuery}
                onSearch={setTeamQuery}
                long={filterTeams.long}
                hasMore={filterTeams.hasMore}
                loadingMore={filterTeams.loadingMore}
                more={filterTeams.more}
              />
            }
            projects={filterProjects.projects}
            projectPicker={
              <PickerPages
                label={t("tasks:filters.findProject")}
                q={filterProjects.q}
                onSearch={filterProjects.setQ}
                long={filterProjects.long}
                hasMore={filterProjects.hasMore}
                loadingMore={filterProjects.loadingMore}
                more={filterProjects.more}
              />
            }
            shown={matching ?? 0}
            total={matching === undefined ? undefined : total}
          />
          <SuggestionsPanel />
          {found.active && found.meaning === false && !found.loading && (
            <p className="text-xs text-muted-foreground">{t("explorer.meaningOff")}</p>
          )}
          {graphOn && !(error || listError || found.error) ? (
            graph.error ? (
              <p role="alert" className="text-sm text-destructive">
                {graph.error}{" "}
                <Button size="xs" variant="outline" onClick={() => void graph.reload()}>
                  {t("common:tryAgain")}
                </Button>
              </p>
            ) : !graph.data ? (
              <Loading />
            ) : (
              <Suspense fallback={<Loading />}>
                <GraphView
                  data={graph.data}
                  filter={filter}
                  hits={hits}
                  dim={search.dim === "3d" ? "3d" : "2d"}
                  setDim={(d) => set({ dim: d === "3d" ? "3d" : undefined })}
                />
              </Suspense>
            )
          ) : error || listError || found.error ? (
            <p role="alert" className="text-sm text-destructive">
              {error ?? listError ?? found.error}{" "}
              <Button size="xs" variant="outline" onClick={() => void reload()}>
                {t("common:tryAgain")}
              </Button>
            </p>
          ) : !shown ? (
            <Loading />
          ) : counts.data?.total === 0 ? (
            <Empty>
              <Trans
                t={t}
                i18nKey="explorer.empty"
                components={{
                  write: (
                    <button type="button" className="underline" onClick={() => setCreating(true)} />
                  ),
                }}
              />
            </Empty>
          ) : shown.length === 0 ? (
            <Empty>
              <Trans
                t={t}
                i18nKey="explorer.noMatch"
                components={{
                  clear: <button type="button" className="underline" onClick={clear} />,
                }}
              />
            </Empty>
          ) : (
            <>
              <Results
                items={shown}
                bots={bots}
                when={(iso) => formatDateTime(iso, tf)}
                onTag={(tag) => set({ tag: [...new Set([...filter.tags, tag])].join(",") })}
              />
              {!found.active && listed.hasNextPage && (
                <LoadMore
                  hasMore
                  loading={listed.isFetchingNextPage}
                  onMore={() => void listed.fetchNextPage()}
                />
              )}
            </>
          )}
        </div>
      </PageFrame>
      <Drawer
        open={creating}
        onClose={closeCreate}
        title={t("explorer.newItem")}
        description={t("explorer.newItemHint")}
      >
        <form onSubmit={add} className="space-y-2">
          <Fields
            meta
            links="memory"
            bots={bots}
            teams={formTeams.teams}
            moreTeams={
              formTeams.hasMore && (
                <LoadMore hasMore loading={formTeams.loadingMore} onMore={formTeams.more} />
              )
            }
            projects={formProjects.projects}
            moreProjects={
              formProjects.hasMore && (
                <LoadMore hasMore loading={formProjects.loadingMore} onMore={formProjects.more} />
              )
            }
            page={{ title: search.create ?? "", howto: "", content: "", tags: [] }}
          />
          <Button type="submit">{t("explorer.saveItem")}</Button>
          {feedback}
        </form>
      </Drawer>
    </>
  );
}

import { CaretLeftIcon, PlayIcon, StopIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { LoadMore } from "@/components/load-more";
import { t as translate, Trans, useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { appsApi, type Published } from "../apps/apps-api";
import { errorMessage } from "../chat/chat-client";
import { Loading } from "../shared/ui";
import { CodeEditor } from "./code-editor";
import { pathProblem, renameFile } from "./files";
import { collectInputs, withDefaults, type FieldValue } from "./inputs";
import {
  playgroundApi,
  playgroundQueries,
  RUNNER_KEY,
  type Playground,
  type PlaygroundDraft,
  type PlaygroundLanguage,
  type PlaygroundRunner,
} from "./playground-api";
import { ActionHint } from "@/components/action-hint";
import { Button, Input, Select } from "@/components/ui";
import { FileTabs, History, InputsPanel, tab } from "./playground-parts";
import type { PlaygroundSearch } from "./playground-search";
import { BrowserPreview, RunView } from "./run-output";

const toDraft = (p: Playground): PlaygroundDraft => ({
  title: p.title,
  language: p.language,
  runner: p.runner,
  entry: p.entry,
  files: p.files.map(({ path, content }) => ({ path, content })),
  inputs: p.inputs,
  visibility: p.visibility,
});

/** The keys that run the playground: Cmd+Enter or Ctrl+Enter, and F9. */
export const isRunKey = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey">) =>
  e.key === "F9" || ((e.metaKey || e.ctrlKey) && e.key === "Enter");
const MAC = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform);
const RUN_KEYS = `${MAC ? "⌘" : "Ctrl"}+Enter`;

type Panel = "output" | "inputs" | "runs";

/**
 * One playground, laid out as an editor: a toolbar on top, the files in the left pane, and what a run printed, the inputs and the runs in
 * the right pane. The owner edits and saves; anyone who can read a shared playground runs it and forks it. The open file, the run on
 * screen and the tab of the right pane are in the address (`search`). Cmd/Ctrl+Enter and F9 run it.
 */
export function PlaygroundPage({
  id,
  search,
  setSearch,
  onOpen,
  onLeave,
  onOpenApp,
}: {
  id: string;
  search: PlaygroundSearch;
  setSearch: (
    patch: Partial<Record<keyof PlaygroundSearch, string | undefined>>,
    options?: { replace?: boolean },
  ) => void;
  /** Opens another playground (a fork). */
  onOpen: (id: string) => void;
  /** Back to the list. */
  onLeave: () => void;
  /** Opens the app a publish made. Absent: the notice names it without a link. */
  onOpenApp?: (slug: string) => void;
}) {
  const { t } = useTranslation(["playground", "common"]);
  const qc = useQueryClient();
  const detail = useQuery(playgroundQueries.detail(id));
  const languages = useQuery(playgroundQueries.languages());
  // The server keeps the last runs of a playground only, so they fit in the first page.
  const runsQuery = useInfiniteQuery(playgroundQueries.runs(id));
  const pg = detail.data;
  const serverDraft = useMemo(() => (pg ? toDraft(pg) : undefined), [pg]);
  /** What the owner changed and did not save. Absent: the screen shows the saved playground. */
  const [edits, setEdits] = useState<PlaygroundDraft>();
  /** The saved version the edits started from. A newer one means someone else saved in the meantime. */
  const [from, setFrom] = useState<number>();
  const [fields, setFields] = useState<Record<string, FieldValue>>({});
  /** What the last Publish made, shown until the next change. */
  const [published, setPublished] = useState<Published>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [page, setPage] = useState<string>();
  const [confirming, setConfirming] = useState(false);

  // The keys are taken on the window, in the capture phase: the editor never sees Cmd+Enter (it would add a line).
  const runRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isRunKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) runRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const runs = flatItems(runsQuery.data);
  const selectedRun = search.run ?? runs[0]?.id;
  const runQuery = useQuery({
    ...playgroundQueries.run(selectedRun ?? ""),
    enabled: Boolean(selectedRun),
    refetchInterval: (q) => (q.state.data?.status === "running" ? 1000 : false),
  });

  const draft = edits ?? serverDraft;
  if (detail.isLoading || !pg || !draft) {
    return detail.error ? (
      <div className="mx-auto max-w-3xl space-y-3 p-8">
        <Alert theme="danger">{errorMessage(detail.error)}</Alert>
        <Button size="sm" variant="outline" onClick={onLeave}>
          {t("page.back")}
        </Button>
      </div>
    ) : (
      <Loading />
    );
  }

  const canEdit = pg.mine;
  const unsaved = canEdit && (edits !== undefined || Object.keys(fields).length > 0);
  const changedElsewhere = edits !== undefined && from !== undefined && pg.version !== from;
  const edit = (patch: Partial<PlaygroundDraft>) => {
    if (edits === undefined) setFrom(pg.version);
    setEdits({ ...draft, ...patch });
  };
  const discard = () => {
    setEdits(undefined);
    setFrom(undefined);
    setFields({});
  };
  const openPath = draft.files.some((f) => f.path === search.file) ? search.file! : draft.entry;
  const info = languages.data?.find((l) => l.id === draft.language);
  const allowed = (info?.runners ?? [draft.runner]).filter(
    (r) =>
      r === draft.runner ||
      r === "browser" ||
      (r === "host" && info?.hostVersion && info.host !== false) ||
      (r === "container" && info?.container),
  );
  /** Why the server runner chosen for this playground cannot run it here, if it cannot. */
  const hostNote =
    draft.runner !== "host" || !info
      ? undefined
      : info.host === false
        ? t("page.hostOff")
        : info.hostVersion
          ? undefined
          : t("page.notInstalled", { language: info.label });
  const running = runQuery.data?.status === "running";
  const browser = draft.runner === "browser";
  const panel: Panel = search.panel ?? "output";
  const showPanel = (p: Panel) =>
    setSearch({ panel: p === "output" ? undefined : p }, { replace: true });

  async function save(): Promise<boolean> {
    setBusy("Saving");
    setError(undefined);
    try {
      const saved = await playgroundApi.update(id, pg!.version, {
        ...draft!,
        inputs: withDefaults(draft!.inputs, fields),
      });
      qc.setQueryData(playgroundQueries.detail(id).queryKey, saved);
      void qc.invalidateQueries({ queryKey: ["playground", "list"] });
      discard();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  async function run() {
    if (busy !== undefined || running) return;
    setError(undefined);
    let values: Record<string, unknown>;
    try {
      values = collectInputs(draft!.inputs, fields);
    } catch (e) {
      setError(errorMessage(e));
      return;
    }
    // The server runs and builds what is saved, so a change to the files or settings is saved first. New input values are only for this run.
    if (canEdit && edits !== undefined && !(await save())) return;
    setBusy(browser ? "Building" : "Starting");
    try {
      if (browser) {
        setPage(
          await playgroundApi.build(id, {
            files: draft!.files,
            entry: draft!.entry,
            inputs: values,
          }),
        );
        setSearch({ panel: undefined }, { replace: true });
      } else {
        const started = await playgroundApi.run(id, values);
        setSearch({ run: started.id, panel: undefined });
        void qc.invalidateQueries({ queryKey: ["playground", "runs", id] });
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  runRef.current = () => void run();

  async function attempt(label: string, work: () => Promise<unknown>) {
    setBusy(label);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }

  const runHint = translate("playground:page.runHint", { keys: RUN_KEYS });
  const tabs: { id: Panel; label: string }[] = [
    { id: "output", label: browser ? t("preview") : t("page.output") },
    {
      id: "inputs",
      label: draft.inputs.length
        ? t("page.inputsNumbered", { number: draft.inputs.length })
        : t("page.inputs"),
    },
    ...(browser
      ? []
      : [
          {
            id: "runs" as const,
            label: runs.length ? t("page.runsNumbered", { number: runs.length }) : t("page.runs"),
          },
        ]),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <ActionHint label={t("page.all")} side="bottom">
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("page.all")}
            onClick={onLeave}
            className="px-2"
          >
            <CaretLeftIcon className="size-4" />
          </Button>
        </ActionHint>
        {running && selectedRun ? (
          <Button
            size="sm"
            variant="destructive"
            onClick={() => void attempt("Stopping", () => playgroundApi.cancel(selectedRun))}
          >
            <StopIcon className="size-4" /> {t("page.stop")}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="default"
            title={t("page.runTitle", { hint: runHint })}
            aria-keyshortcuts="Control+Enter Meta+Enter F9"
            disabled={busy !== undefined}
            onClick={() => void run()}
          >
            <PlayIcon className="size-4" weight="fill" /> {browser ? t("preview") : t("page.run")}
          </Button>
        )}
        {canEdit ? (
          <Input
            size="small"
            hiddenLabel
            title={t("page.name")}
            maxLength={120}
            value={draft.title}
            onChange={(e) => edit({ title: e.target.value })}
            // The component library sets `input { font-size: 16px }` outside any layer, so only an important utility keeps this at 14px.
            className="text-sm! font-medium"
            container="w-40! max-w-full"
          />
        ) : (
          <h1 className="min-w-0 truncate text-base">{pg.title}</h1>
        )}
        <span className="hidden text-xs text-muted-foreground md:inline">
          {/* Not translated: "v2" is the mark of a version in every language. */}
          {canEdit ? t("page.yours") : t("page.sharedBy", { name: pg.ownerName })} · v{pg.version}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {canEdit ? (
            <>
              <Select
                hiddenLabel
                size="small"
                required={false}
                title={t("language")}
                value={draft.language}
                onChange={(e) => {
                  const language = e.target.value as PlaygroundLanguage;
                  const runners = languages.data?.find((l) => l.id === language)?.runners ?? [];
                  edit({
                    language,
                    ...(runners.includes(draft.runner) ? {} : { runner: runners[0] ?? "host" }),
                  });
                }}
                options={(languages.data ?? []).map((l) => ({ value: l.id, label: l.label }))}
                container="w-36!"
              />
              <Select
                hiddenLabel
                size="small"
                required={false}
                title={t("page.runsOn")}
                value={draft.runner}
                onChange={(e) => edit({ runner: e.target.value as PlaygroundRunner })}
                options={allowed.map((r) => ({ value: r, label: t(RUNNER_KEY[r]) }))}
                container="w-36!"
              />
              <Select
                hiddenLabel
                size="small"
                required={false}
                title={t("page.visibility")}
                value={draft.visibility}
                onChange={(e) => edit({ visibility: e.target.value as "private" | "team" })}
                options={[
                  { value: "private", label: t("page.onlyMe") },
                  { value: "team", label: t("page.theTeam") },
                ]}
                container="w-32!"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!unsaved || busy !== undefined}
                onClick={() => void save()}
              >
                {t("common:save")}
              </Button>
              {(draft.language === "typescript" || draft.language === "javascript") &&
                draft.runner !== "browser" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={unsaved || busy !== undefined}
                    title={unsaved ? t("page.publishSaveFirst") : t("page.publishTitle")}
                    onClick={() =>
                      void attempt("Publishing", async () => {
                        setPublished(await appsApi.publish({ playgroundId: id }));
                        void qc.invalidateQueries({ queryKey: ["apps"] });
                      })
                    }
                  >
                    {t("page.publish")}
                  </Button>
                )}
              {confirming ? (
                <span
                  role="group"
                  aria-label={t("page.archiveQuestion", { title: pg.title })}
                  className="inline-flex items-center gap-1"
                >
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() =>
                      void attempt("Archiving", async () => {
                        await playgroundApi.archive(id);
                        void qc.invalidateQueries({ queryKey: ["playground", "list"] });
                        onLeave();
                      })
                    }
                  >
                    {t("page.archiveConfirm")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                    {t("page.keep")}
                  </Button>
                </span>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                  {t("page.archive")}
                </Button>
              )}
            </>
          ) : (
            <>
              <span className="text-xs text-muted-foreground">
                {info?.label} · {t(RUNNER_KEY[draft.runner])}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== undefined}
                onClick={() =>
                  void attempt("Forking", async () => onOpen((await playgroundApi.fork(id)).id))
                }
              >
                {t("page.fork")}
              </Button>
            </>
          )}
        </div>
      </div>
      {published && (
        <div className="border-b px-3 py-2">
          <Alert theme="success">
            <Trans
              t={t}
              i18nKey="page.published"
              values={{
                name: published.app.name,
                slug: published.app.slug,
                number: published.version.n,
              }}
              components={{ code: <code /> }}
            />{" "}
            {published.changes.added.length > 0 &&
              `${t("page.newTools", { tools: published.changes.added.join(", ") })} `}
            {published.changes.removed.length > 0 &&
              `${t("page.removedTools", { tools: published.changes.removed.join(", ") })} `}
            {onOpenApp && (
              <Button
                size="sm"
                variant="outline"
                className="ml-2"
                onClick={() => onOpenApp(published.app.slug)}
              >
                {t("page.openApp")}
              </Button>
            )}
          </Alert>
        </div>
      )}
      {(error || changedElsewhere || hostNote) && (
        <div className="space-y-2 border-b px-3 py-2">
          {error && <Alert theme="danger">{error}</Alert>}
          {changedElsewhere && (
            <Alert theme="warn">
              {t("page.changedElsewhere", { version: pg.version })}
              <Button size="sm" variant="outline" className="ml-2" onClick={discard}>
                {t("page.discard")}
              </Button>
            </Alert>
          )}
          {hostNote && <Alert theme="warn">{hostNote}</Alert>}
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-cols-2 lg:grid-rows-1">
        <section aria-label={t("files")} className="flex min-h-0 min-w-0 flex-col lg:border-r">
          <FileTabs
            files={draft.files}
            entry={draft.entry}
            open={openPath}
            canEdit={canEdit}
            onOpen={(path) => setSearch({ file: path === draft.entry ? undefined : path })}
            onAdd={(path) => {
              const why = pathProblem(path, draft.files);
              if (why) return why;
              edit({ files: [...draft.files, { path, content: "" }] });
              setSearch({ file: path });
              return undefined;
            }}
            onRemove={(path) => {
              edit({ files: draft.files.filter((f) => f.path !== path) });
              if (openPath === path) setSearch({ file: undefined });
            }}
            onEntry={(path) => edit({ entry: path })}
            onRename={(from, to) => {
              const renamed = renameFile(draft, from, to);
              if ("problem" in renamed) return renamed.problem;
              edit(renamed);
              setSearch({ file: draft.entry === from ? undefined : to });
              return undefined;
            }}
          />
          <div className="min-h-0 flex-1 overflow-hidden">
            <CodeEditor
              path={openPath}
              value={draft.files.find((f) => f.path === openPath)?.content ?? ""}
              readOnly={!canEdit}
              onChange={(content) =>
                edit({
                  files: draft.files.map((f) => (f.path === openPath ? { ...f, content } : f)),
                })
              }
            />
          </div>
        </section>
        <section
          aria-label={t("page.result")}
          className="flex min-h-0 min-w-0 flex-col border-t lg:border-t-0"
        >
          <div
            role="group"
            aria-label={t("page.resultPanel")}
            className="flex min-h-11 items-center gap-1 border-b px-2 py-1.5"
          >
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={panel === item.id}
                onClick={() => showPanel(item.id)}
                className={tab}
              >
                {item.label}
              </button>
            ))}
            <span className="ml-auto hidden px-2 text-xs text-muted-foreground xl:inline">
              {t("page.toRun", { hint: runHint })}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {panel === "inputs" ? (
              <InputsPanel
                specs={draft.inputs}
                fields={fields}
                canEdit={canEdit}
                onField={(name, value) => setFields((f) => ({ ...f, [name]: value }))}
                onSpecs={(inputs) => edit({ inputs })}
              />
            ) : panel === "runs" && !browser ? (
              <>
                <History
                  runs={runs}
                  selected={selectedRun}
                  onSelect={(run) => setSearch({ run, panel: undefined })}
                />
                {runsQuery.hasNextPage && (
                  <LoadMore
                    hasMore
                    loading={runsQuery.isFetchingNextPage}
                    onMore={() => void runsQuery.fetchNextPage()}
                  />
                )}
              </>
            ) : browser ? (
              page ? (
                <BrowserPreview html={page} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("page.pressPreview", { hint: runHint })}
                </p>
              )
            ) : runQuery.data ? (
              <RunView
                run={runQuery.data}
                onRestore={
                  canEdit
                    ? (files) => {
                        edit({ files });
                        setSearch({ file: undefined });
                      }
                    : undefined
                }
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {selectedRun ? t("page.loadingRun") : t("page.pressRun", { hint: runHint })}
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

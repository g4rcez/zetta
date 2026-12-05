import { ArrowLeftIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { LoadMore } from "@/components/load-more";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import type { BotFilters } from "../chat/use-bots";
import { relativeTime } from "../shared/relative-time";
import { SearchBotPicker } from "@/components/bot-picker-pages";
import { Badge, card, Empty, Loading } from "../shared/ui";
import {
  appsApi,
  appsQueries,
  type AppCallRow,
  type AppDetail,
  type CallStatus,
  type ToolManifest,
  type ToolPolicy,
} from "./apps-api";
import { formatSize } from "../artifacts/artifacts-api";
import { AppFrame } from "./app-frame";
import type { AppSearch } from "./apps-search";

type Tab = "open" | "tools" | "data" | "versions" | "bots" | "calls";
const TABS = [
  { id: "open", labelKey: "apps:page.open" },
  { id: "tools", labelKey: "apps:tools" },
  { id: "data", labelKey: "apps:page.data" },
  { id: "versions", labelKey: "apps:page.versions" },
  { id: "bots", labelKey: "apps:page.bots" },
  { id: "calls", labelKey: "apps:page.calls" },
] as const satisfies readonly { id: Tab; labelKey: string }[];
/** Only a bot of the person's own can be given an app. */
const MINE: BotFilters = { owner: "me" };
const POLICIES = [
  { value: null, labelKey: "apps:policy.default", hintKey: "apps:policy.defaultHint" },
  { value: "ask", labelKey: "apps:policy.ask", hintKey: "apps:policy.askHint" },
  { value: "auto", labelKey: "apps:policy.auto", hintKey: "apps:policy.autoHint" },
  { value: "block", labelKey: "apps:policy.block", hintKey: "apps:policy.blockHint" },
] as const satisfies readonly { value: ToolPolicy | null; labelKey: string; hintKey: string }[];
const STATUS = {
  ok: { labelKey: "apps:call.ok", tone: "success" },
  failed: { labelKey: "apps:call.failed", tone: "danger" },
  denied: { labelKey: "apps:call.denied", tone: "danger" },
  expired: { labelKey: "apps:call.expired", tone: "neutral" },
  running: { labelKey: "apps:call.running", tone: "neutral" },
  pending_approval: { labelKey: "apps:call.waiting", tone: "warning" },
} as const satisfies Record<
  CallStatus,
  { labelKey: string; tone: "success" | "danger" | "warning" | "neutral" }
>;
const SOURCE_KEY = {
  bot: "apps:call.source.bot",
  routine: "apps:call.source.routine",
  workflow: "apps:call.source.workflow",
  mcp: "apps:call.source.mcp",
  ui: "apps:call.source.ui",
  code: "apps:call.source.code",
} as const satisfies Record<AppCallRow["source"], string>;

/** One app: its tools and how each is guarded, its versions, which bots may use it, and its calls. Only the owner changes it. */
export function AppPage({
  appRef,
  search,
  setSearch,
  onLeave,
}: {
  appRef: string;
  search: AppSearch;
  setSearch: (patch: Partial<Record<keyof AppSearch, string | undefined>>) => void;
  onLeave: () => void;
}) {
  const { t } = useTranslation(["apps"]);
  const qc = useQueryClient();
  const detail = useQuery(appsQueries.detail(appRef));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const app = detail.data;
  // An app with a page opens on it; one with tools only opens on its tools. The default stays out of the address.
  const defaultTab: Tab = app?.ui ? "open" : "tools";
  // The Data tab exists for an app with a tool that declares storage.
  const keepsData = app?.manifest?.tools.some((t) => t.storage) ?? false;
  const tab: Tab = search.tab ?? defaultTab;

  /** Runs a change, shows its error, and refreshes everything about apps. */
  async function act(label: string, work: () => Promise<unknown>) {
    setBusy(label);
    setError(undefined);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: ["apps"] });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl min-w-0 shrink-0 space-y-6 p-4 md:p-8">
        <Link
          to="/apps"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeftIcon aria-hidden="true" /> {t("title")}
        </Link>
        {detail.isPending ? (
          <Loading />
        ) : detail.error || !app ? (
          <p role="alert" className="text-sm text-destructive">
            {detail.error ? errorMessage(detail.error) : t("page.gone")}
          </p>
        ) : (
          <>
            <header className="space-y-2 border-b pb-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h1 className="text-2xl text-balance">{app.name}</h1>
                  <p className="text-sm text-muted-foreground">
                    <code>apps.{app.slug}</code> ·{" "}
                    {app.version ? t("page.version", { number: app.version }) : t("notPublished")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={app.visibility === "team" ? "info" : "neutral"}>
                    {!app.isOwner
                      ? t("teamApp")
                      : app.visibility === "team"
                        ? t("page.shared")
                        : t("private")}
                  </Badge>
                  {app.isOwner && app.sourcePlaygroundId && (
                    <Link
                      to="/playground/$id"
                      params={{ id: app.sourcePlaygroundId }}
                      className="text-sm underline"
                    >
                      {t("page.editCode")}
                    </Link>
                  )}
                </div>
              </div>
              {app.description && (
                <p className="text-sm text-pretty text-muted-foreground">{app.description}</p>
              )}
              {app.isOwner && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== undefined}
                    onClick={() =>
                      void act("Sharing", () =>
                        appsApi.update(app.id, {
                          visibility: app.visibility === "team" ? "private" : "team",
                        }),
                      )
                    }
                  >
                    {app.visibility === "team" ? t("page.makePrivate") : t("page.share")}
                  </Button>
                  {confirming ? (
                    <span
                      role="group"
                      aria-label={t("page.archiveQuestion", { name: app.name })}
                      className="inline-flex gap-1"
                    >
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy !== undefined}
                        onClick={() =>
                          void act(
                            "Archiving",
                            async () => (await appsApi.archive(app.id), onLeave()),
                          )
                        }
                      >
                        {t("page.archiveConfirm")}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirming(false)}>
                        {t("page.keep")}
                      </Button>
                    </span>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
                      {t("page.archive")}
                    </Button>
                  )}
                </div>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </header>
            <div role="group" aria-label={t("page.section")} className="flex flex-wrap gap-1">
              {TABS.filter(
                (item) => (item.id !== "open" || app.ui) && (item.id !== "data" || keepsData),
              ).map((item) => (
                <Button
                  key={item.id}
                  size="sm"
                  variant={tab === item.id ? "default" : "outline"}
                  aria-pressed={tab === item.id}
                  onClick={() => setSearch({ tab: item.id === defaultTab ? undefined : item.id })}
                >
                  {t(item.labelKey)}
                </Button>
              ))}
            </div>
            {tab === "tools" && <ToolsSection app={app} busy={busy !== undefined} act={act} />}
            {tab === "data" && keepsData && (
              <DataSection appRef={appRef} isOwner={app.isOwner} act={act} />
            )}
            {tab === "versions" && (
              <VersionsSection app={app} busy={busy !== undefined} act={act} />
            )}
            {tab === "bots" && <BotsSection appRef={appRef} act={act} />}
            {tab === "calls" && <CallsSection appRef={appRef} />}
          </>
        )}
      </div>
      {/* The app page uses the full width of the content area and has no border of its own. */}
      {tab === "open" && app?.ui && <AppFrame appRef={appRef} className="flex-1" />}
    </div>
  );
}

type Act = (label: string, work: () => Promise<unknown>) => Promise<void>;

function ToolsSection({ app, busy, act }: { app: AppDetail; busy: boolean; act: Act }) {
  const { t } = useTranslation(["apps"]);
  const tools = app.manifest?.tools ?? [];
  if (!tools.length) return <Empty>{t("tool.none")}</Empty>;
  return (
    <ul className="space-y-3">
      {tools.map((tool) => (
        <ToolCard key={tool.name} app={app} tool={tool} busy={busy} act={act} />
      ))}
    </ul>
  );
}

function ToolCard({
  app,
  tool,
  busy,
  act,
}: {
  app: AppDetail;
  tool: ToolManifest;
  busy: boolean;
  act: Act;
}) {
  const { t } = useTranslation(["apps"]);
  const [open, setOpen] = useState(false);
  const chosen = app.settings.toolPolicy?.[tool.name] ?? null;
  return (
    <li className={`${card} min-w-0 space-y-2`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <code className="text-sm">{tool.name}</code>
          <p className="text-sm text-pretty text-muted-foreground">
            {tool.description || t("tool.noDescription")}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Badge tone={tool.kind === "mutation" ? "warning" : "neutral"}>
            {tool.kind === "mutation" ? t("kind.mutation") : t("kind.query")}
          </Badge>
          <span className="text-xs text-muted-foreground">{app.policies[tool.name]}</span>
        </div>
      </div>
      {tool.accounts.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("tool.needsAccount", { accounts: tool.accounts.join(", ") })}
        </p>
      )}
      {app.isOwner && (
        <div
          role="group"
          aria-label={t("tool.guarded", { tool: tool.name })}
          className="flex flex-wrap gap-1"
        >
          {POLICIES.map((p) => (
            <Button
              key={p.labelKey}
              size="sm"
              variant={chosen === p.value ? "default" : "outline"}
              aria-pressed={chosen === p.value}
              title={t(p.hintKey)}
              disabled={busy}
              onClick={() =>
                void act("Saving", () => appsApi.setPolicy(app.id, tool.name, p.value))
              }
            >
              {t(p.labelKey)}
            </Button>
          ))}
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="text-xs text-muted-foreground underline"
      >
        {open ? t("tool.hideInput") : t("tool.showInput")}
      </button>
      {open && (
        <pre className="max-h-64 overflow-auto rounded bg-muted/60 p-2 text-xs break-words whitespace-pre-wrap">
          {JSON.stringify(tool.input, null, 2)}
        </pre>
      )}
    </li>
  );
}

function VersionsSection({ app, busy, act }: { app: AppDetail; busy: boolean; act: Act }) {
  const { t } = useTranslation(["apps"]);
  if (!app.versions.length) return <Empty>{t("version.none")}</Empty>;
  return (
    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
      {app.versions.map((v) => (
        <li
          key={v.id}
          className="flex min-w-0 items-center justify-between gap-3 px-4 py-3 text-sm"
        >
          <div className="min-w-0">
            <p>
              {t("version.name", { number: v.n })}{" "}
              {v.active && <Badge tone="success">{t("version.active")}</Badge>}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {v.note || t("version.noNote")} · {t("count.tools", { count: v.tools })} ·{" "}
              {relativeTime(v.createdAt)}
              {v.publishedByBotId ? t("version.byBot") : ""}
            </p>
          </div>
          {app.isOwner && !v.active && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void act("Rolling back", () => appsApi.rollback(app.id, v.n))}
            >
              {t("version.use", { number: v.n })}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function BotsSection({ appRef, act }: { appRef: string; act: Act }) {
  const { t } = useTranslation(["apps"]);
  const granted = useQuery(appsQueries.bots(appRef));
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    if (granted.data) setSelected(granted.data);
  }, [granted.data]);
  if (granted.isPending) return <Loading />;
  const changed =
    selected.length !== (granted.data ?? []).length ||
    selected.some((id) => !(granted.data ?? []).includes(id));
  return (
    <div className={`${card} space-y-3`}>
      <p className="text-sm text-pretty text-muted-foreground">{t("bots.intro")}</p>
      <SearchBotPicker filters={MINE} selected={selected} onChange={setSelected} />
      <Button
        size="sm"
        disabled={!changed}
        onClick={() => void act("Saving", () => appsApi.setBots(appRef, selected))}
      >
        {t("bots.save")}
      </Button>
    </div>
  );
}

/** The two-step confirmation before records are deleted: the destructive button, and a way to back out. */
function ConfirmClear({
  scope,
  onConfirm,
  onKeep,
}: {
  scope: "mine" | "all";
  onConfirm: () => void;
  onKeep: () => void;
}) {
  const { t } = useTranslation(["apps"]);
  return (
    <span
      role="group"
      aria-label={scope === "mine" ? t("data.mineQuestion") : t("data.allQuestion")}
      className="inline-flex gap-1"
    >
      <Button size="sm" variant="destructive" onClick={onConfirm}>
        {scope === "mine" ? t("data.deleteMine") : t("data.deleteAll")}
      </Button>
      <Button size="sm" variant="outline" onClick={onKeep}>
        {t("page.keep")}
      </Button>
    </span>
  );
}

/** What the app keeps. Numbers only: the page and the tools are how the content is read and changed. */
function DataSection({ appRef, isOwner, act }: { appRef: string; isOwner: boolean; act: Act }) {
  const { t } = useTranslation(["apps"]);
  const data = useQuery(appsQueries.data(appRef));
  const [asking, setAsking] = useState<"mine" | "all">();
  if (data.isPending) return <Loading />;
  if (data.error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(data.error)}
      </p>
    );
  const { collections } = data.data;
  if (!collections.length) return <Empty>{t("data.nothing")}</Empty>;
  const clear = (scope: "mine" | "all") =>
    void act("Deleting data", async () => {
      await appsApi.clearData(appRef, scope);
      setAsking(undefined);
    });
  return (
    <div className="space-y-4">
      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {collections.map((c) => (
          <li
            key={c.name}
            className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
          >
            <div className="min-w-0">
              <code className="text-xs">{c.name}</code>
              <p className="text-xs text-muted-foreground">
                {c.kind === "shared" ? t("data.shared") : t("data.personal")}
                {c.otherRecords ? t("data.others", { number: c.otherRecords }) : ""}
              </p>
            </div>
            <span className="text-xs text-muted-foreground">
              {t("data.records", { count: c.records })} · {formatSize(c.bytes)}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {asking === "mine" ? (
          <ConfirmClear
            scope="mine"
            onConfirm={() => clear("mine")}
            onKeep={() => setAsking(undefined)}
          />
        ) : (
          <Button size="sm" variant="outline" onClick={() => setAsking("mine")}>
            {t("data.deleteMine")}
          </Button>
        )}
        {isOwner &&
          (asking === "all" ? (
            <ConfirmClear
              scope="all"
              onConfirm={() => clear("all")}
              onKeep={() => setAsking(undefined)}
            />
          ) : (
            <Button size="sm" variant="outline" onClick={() => setAsking("all")}>
              {t("data.deleteAll")}
            </Button>
          ))}
      </div>
      <p className="text-xs text-muted-foreground">{t("data.note")}</p>
    </div>
  );
}

function CallsSection({ appRef }: { appRef: string }) {
  const { t } = useTranslation(["apps"]);
  const calls = useInfiniteQuery(appsQueries.calls(appRef));
  if (calls.isPending) return <Loading />;
  if (calls.error && !calls.data)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(calls.error)}
      </p>
    );
  const rows = flatItems(calls.data);
  if (!rows.length && !calls.hasNextPage) return <Empty>{t("call.none")}</Empty>;
  return (
    <>
      <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {rows.map((c) => (
          <CallLine key={c.id} call={c} />
        ))}
        {calls.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={calls.isFetchingNextPage}
            onMore={() => void calls.fetchNextPage()}
          />
        )}
      </ul>
      <p className="text-xs text-muted-foreground">{t("call.waitingNote")}</p>
    </>
  );
}

function CallLine({ call }: { call: AppCallRow }) {
  const { t } = useTranslation(["apps"]);
  const s = STATUS[call.status];
  return (
    <li className="flex min-w-0 items-start justify-between gap-3 px-4 py-3 text-sm">
      <div className="min-w-0">
        <code className="text-xs">{call.tool}</code>
        <p className="truncate text-xs text-muted-foreground">
          {t(SOURCE_KEY[call.source])} · {relativeTime(call.createdAt)}
          {call.durationMs !== null ? ` · ${call.durationMs} ms` : ""}
        </p>
        {call.error && <p className="text-xs break-words text-destructive">{call.error}</p>}
      </div>
      <Badge tone={s.tone}>{t(s.labelKey)}</Badge>
    </li>
  );
}

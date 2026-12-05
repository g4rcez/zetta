import { ActionHint } from "@/components/action-hint";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  WaveformIcon,
  CodeIcon,
  FileIcon,
  FileImageIcon,
  FileCodeIcon,
  FileTextIcon,
  CaretDownIcon,
  FilmStripIcon,
  GlobeIcon,
  PushPinIcon,
  MagnifyingGlassIcon,
  TableIcon,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "@/lib/notify";

import { BotIdentity } from "@/components/bot-identity";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { LoadMore } from "@/components/load-more";
import { Button, Progress } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems, mapItems, removeItem, type Pages } from "@/lib/page";
import { errorMessage, type Bot } from "../chat/chat-client";
import { useBotsById } from "../chat/use-bots";
import { Badge, ConfirmButton, Empty, field, list, listItem } from "../shared/ui";
import {
  ARTIFACT_KINDS,
  artifactsApi,
  artifactsQueries,
  formatSize,
  kindLabel,
  type Artifact,
  type ArtifactFilter,
  type ArtifactKind,
  type ArtifactListFilter,
  type ArtifactSort,
  type ArtifactUsage,
  type ListedArtifact,
} from "./artifacts-api";
import { relativeTime } from "../shared/relative-time";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";

const NO_ARTIFACTS: ListedArtifact[] = [];

export const KIND_ICON: Record<ArtifactKind, PhosphorIcon> = {
  html: GlobeIcon,
  markdown: FileTextIcon,
  text: FileTextIcon,
  code: CodeIcon,
  csv: TableIcon,
  json: FileCodeIcon,
  image: FileImageIcon,
  video: FilmStripIcon,
  audio: WaveformIcon,
  pdf: FileIcon,
  zip: ArchiveIcon,
  binary: FileIcon,
};

/** Everything the bots delivered. The list never loads file content: a row opens the preview page. */
export function ArtifactsPage({ filter }: { filter: ArtifactFilter }) {
  const { t } = useTranslation(["artifacts", "common"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [q, setQ] = useState(filter.q ?? "");
  const [manage, setManage] = useState(Boolean(filter.sort));
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const { bot, kind, sort } = filter;
  const search = filter.q ?? "";

  // Versions are only folded in the default view; cleanup lists every file on its own.
  const listOptions = artifactsQueries.list({
    bot,
    kind,
    q: search,
    sort,
    view: manage ? "files" : "latest",
  });
  const listQuery = useInfiniteQuery({
    ...listOptions,
    // A new filter keeps the old rows on screen until the new ones arrive.
    placeholderData: keepPreviousData,
  });
  const rows = listQuery.data
    ? flatItems(listQuery.data)
    : listQuery.isError
      ? NO_ARTIFACTS
      : undefined;
  const listError = listQuery.error;
  useEffect(() => {
    if (listError) toast.error(errorMessage(listError), { id: "artifacts-load" });
  }, [listError]);
  const usage = useQuery(artifactsQueries.usage()).data;

  const set = (next: ArtifactFilter) =>
    void navigate({ to: "/artifacts", search: { ...filter, ...next }, replace: true });
  // The search box waits for a pause in typing before it asks the server.
  useEffect(() => {
    if (q.trim() === search) return;
    const t = setTimeout(() => set({ q: q.trim() || undefined }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  // A row may sit in the list or among one file's older versions: both are changed at once.
  const writeLists = (write: (data: Pages<ListedArtifact>) => Pages<ListedArtifact> | undefined) =>
    qc.setQueriesData<Pages<ListedArtifact>>(
      { queryKey: ["artifacts", "list"] },
      (data) => data && write(data),
    );
  const pin = (a: Artifact) =>
    artifactsApi.pin(a.id, !a.pinnedAt).then(
      (u) => {
        writeLists((data) => mapItems(data, (x) => (x.id === u.id ? { ...x, ...u } : x)));
        void qc.invalidateQueries({ queryKey: ["artifacts"] });
      },
      (e) => void toast.error(errorMessage(e)),
    );
  const remove = (a: Artifact) =>
    artifactsApi.remove(a.id).then(
      () => {
        writeLists((data) => removeItem(data, (x) => x.id === a.id));
        void qc.invalidateQueries({ queryKey: ["artifacts"] });
      },
      (e) => void toast.error(errorMessage(e)),
    );
  const toggleManage = () => {
    setManage(!manage);
    // Leaving the cleanup view goes back to newest first.
    if (manage && sort) set({ sort: undefined });
  };
  // The authors of the rows on screen, read by id.
  const { byId } = useBotsById(rows?.map((a) => a.botId) ?? []);
  const filtered = Boolean(bot || kind || search);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-5 p-4 md:p-8">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="space-y-1">
            <h1>{t("title")}</h1>
            <p className="text-sm text-muted-foreground">{t("list.intro")}</p>
          </div>
          {usage && (
            <UsageBar usage={usage} manage={manage} sort={sort} onSort={(v) => set({ sort: v })} />
          )}
        </header>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1 sm:max-w-xs">
            <MagnifyingGlassIcon
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="search"
              aria-label={t("list.search")}
              placeholder={t("searchByTitle")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className={`${field} pl-9`}
            />
          </div>
          <div className="w-56">
            <SearchBotSelect
              label={t("list.byBot")}
              placeholder={t("list.allBots")}
              value={bot ?? ""}
              onChange={(botId) => set({ bot: botId || undefined })}
            />
          </div>
          <select
            aria-label={t("list.byType")}
            value={kind ?? ""}
            onChange={(e) =>
              set({ kind: (e.target.value || undefined) as ArtifactKind | undefined })
            }
            className={`${field} w-36`}
          >
            <option value="">{t("list.allTypes")}</option>
            {ARTIFACT_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {t(k.labelKey)}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-pressed={manage}
            onClick={toggleManage}
            className="ml-auto rounded-md border px-3 py-2 text-sm hover:bg-muted aria-pressed:bg-muted"
          >
            {t("list.freeSpace")}
          </button>
        </div>
        <div>
          {rows === undefined ? (
            <p className="text-sm text-muted-foreground">{t("common:loading")}</p>
          ) : rows.length === 0 ? (
            <Empty>{filtered ? t("list.noMatch") : t("list.empty")}</Empty>
          ) : (
            <ul className={list}>
              {rows.map((head) => (
                <li key={head.id}>
                  <Row a={head} byId={byId} manage={manage} onPin={pin} onRemove={remove}>
                    {!manage && Boolean(head.olderCount) && (
                      <button
                        type="button"
                        aria-expanded={open.has(head.id)}
                        onClick={() =>
                          setOpen((s) => {
                            const next = new Set(s);
                            if (!next.delete(head.id)) next.add(head.id);
                            return next;
                          })
                        }
                        className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                      >
                        {t("list.older", { count: head.olderCount ?? 0 })}
                        <CaretDownIcon
                          aria-hidden="true"
                          className={`size-3.5 transition-transform ${open.has(head.id) ? "rotate-180" : ""}`}
                        />
                      </button>
                    )}
                  </Row>
                  {!manage && open.has(head.id) && (
                    <OlderVersions
                      filter={{ bot, kind, q: search, sort, versionsOf: head.id }}
                      byId={byId}
                      onPin={pin}
                      onRemove={remove}
                    />
                  )}
                </li>
              ))}
              {listQuery.hasNextPage && !listQuery.isPlaceholderData && (
                <LoadMore
                  as="li"
                  hasMore
                  loading={listQuery.isFetchingNextPage}
                  onMore={() => void listQuery.fetchNextPage()}
                />
              )}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** The other versions of one file, read when the row is opened. Its authors are the head's: the same bot. */
function OlderVersions({
  filter,
  byId,
  onPin,
  onRemove,
}: {
  filter: ArtifactListFilter;
  byId: ReadonlyMap<string, Bot>;
  onPin: (a: Artifact) => void;
  onRemove: (a: Artifact) => void;
}) {
  const { t } = useTranslation(["common"]);
  const older = useInfiniteQuery(artifactsQueries.list(filter));
  return (
    <ul className="divide-y border-t bg-muted/30">
      {older.isPending && (
        <li className="px-6 py-2 text-sm text-muted-foreground">{t("common:loading")}</li>
      )}
      {older.isError && (
        <li role="alert" className="px-6 py-2 text-sm text-destructive">
          {errorMessage(older.error)}
        </li>
      )}
      {flatItems(older.data).map((a) => (
        <li key={a.id} className="pl-6">
          <Row a={a} byId={byId} manage={false} onPin={onPin} onRemove={onRemove} />
        </li>
      ))}
      {older.hasNextPage && (
        <LoadMore
          as="li"
          hasMore
          trigger="press"
          loading={older.isFetchingNextPage}
          onMore={() => void older.fetchNextPage()}
        />
      )}
    </ul>
  );
}

const SORTS = [
  { value: "recent", labelKey: "artifacts:list.recent" },
  { value: "oldest", labelKey: "artifacts:list.oldest" },
  { value: "largest", labelKey: "artifacts:list.largest" },
] as const satisfies readonly { value: ArtifactSort; labelKey: string }[];

/** What the user keeps against their limit. In the cleanup view it also offers the orders that find what to delete. */
function UsageBar({
  usage,
  manage,
  sort,
  onSort,
}: {
  usage: ArtifactUsage;
  manage: boolean;
  sort: ArtifactFilter["sort"];
  onSort: (s: ArtifactFilter["sort"]) => void;
}) {
  const { t } = useTranslation(["artifacts"]);
  const pct = Math.min(100, Math.round((usage.used / usage.quota) * 100));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
      <Progress
        label={t("list.storage")}
        value={pct}
        size="small"
        tone={pct >= 90 ? "danger" : "primary"}
        className="w-40"
      />
      <span>
        {t("list.used", { used: formatSize(usage.used), quota: formatSize(usage.quota) })}
        {pct >= 90 && t("list.full")}
      </span>
      {manage && (
        <select
          aria-label={t("list.order")}
          value={sort ?? "recent"}
          onChange={(e) =>
            onSort(
              e.target.value === "recent" ? undefined : (e.target.value as ArtifactFilter["sort"]),
            )
          }
          className={`${field} w-40`}
        >
          {SORTS.map((o) => (
            <option key={o.value} value={o.value}>
              {t(o.labelKey)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function Row({
  a,
  byId,
  manage,
  onPin,
  onRemove,
  children,
}: {
  a: Artifact;
  byId: ReadonlyMap<string, Bot>;
  manage: boolean;
  onPin: (a: Artifact) => void;
  onRemove: (a: Artifact) => void;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation(["artifacts"]);
  const tf = useTimeFormat();
  const Icon = KIND_ICON[a.kind];
  const author = a.botId
    ? (byId.get(a.botId) ?? { id: a.botId, name: t("deletedBot") })
    : undefined;
  return (
    <div className="flex items-center gap-2 pr-3 hover:bg-muted/50">
      <Link
        to="/artifacts/$artifactId"
        params={{ artifactId: a.id }}
        className={`${listItem} flex flex-1 items-center gap-3 focus-visible:bg-muted/50 focus-visible:outline-none`}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Icon aria-hidden="true" className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{a.title}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {a.description || a.fileName}
          </span>
        </span>
        {a.routineRunId && <Badge tone="info">{t("routine")}</Badge>}
        <Badge>{kindLabel(a.kind)}</Badge>
        {author && <BotIdentity bot={author} size={24} className="hidden w-40 shrink-0 md:flex" />}
        <span className="hidden w-16 shrink-0 text-right text-xs tabular-nums text-muted-foreground sm:block">
          {formatSize(a.size)}
        </span>
        <time
          dateTime={a.createdAt}
          title={formatDateTime(a.createdAt, tf)}
          className="w-24 shrink-0 text-right text-xs text-muted-foreground"
        >
          {relativeTime(a.createdAt)}
        </time>
      </Link>
      {children}
      <ActionHint label={t(a.pinnedAt ? "list.unpin" : "list.pin", { title: a.title })}>
        <Button
          variant={a.pinnedAt ? "link" : "ghost"}
          size="icon-sm"
          aria-pressed={Boolean(a.pinnedAt)}
          aria-label={t(a.pinnedAt ? "list.unpin" : "list.pin", { title: a.title })}
          onClick={() => onPin(a)}
          className="shrink-0"
        >
          <PushPinIcon
            aria-hidden="true"
            weight={a.pinnedAt ? "fill" : "regular"}
            className="size-4"
          />
        </Button>
      </ActionHint>
      {manage && (
        <ConfirmButton
          label={t("delete")}
          question={t("deleteQuestion")}
          confirmLabel={t("delete")}
          variant="destructive"
          size="xs"
          onConfirm={() => onRemove(a)}
        />
      )}
    </div>
  );
}

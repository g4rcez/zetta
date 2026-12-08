import { Alert } from "@g4rcez/components/alert";
import { GlobeIcon, LockIcon, PlusIcon, SquaresFourIcon, UsersIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CANVAS_LIMITS, canManage, type CanvasVisibility } from "@zetta/core/canvas";
import { useState, type ComponentType } from "react";

import { LoadMore } from "@/components/load-more";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import { useDebounced } from "../search/use-debounced";
import { relativeTime } from "../shared/relative-time";
import { ConfirmButton, Empty, Loading, Modal, list, listItem } from "../shared/ui";
import { canvasApi, canvasQueries, type CanvasListItem } from "./canvas-api";
import {
  CANVAS_SCOPES,
  canvasFilters,
  withCanvasSearch,
  type CanvasScope,
  type CanvasSearch,
} from "./canvas-filters";

const SCOPE_KEY = {
  all: "list.scope.all",
  mine: "list.scope.mine",
  shared: "list.scope.shared",
} as const satisfies Record<CanvasScope, string>;
const VISIBILITY = {
  private: { icon: LockIcon, key: "list.visibility.private" },
  people: { icon: UsersIcon, key: "list.visibility.people" },
  team: { icon: GlobeIcon, key: "list.visibility.team" },
} as const satisfies Record<
  CanvasVisibility,
  { icon: ComponentType<{ size?: number; "aria-hidden"?: boolean }>; key: string }
>;
const EMPTY_KEY = {
  all: "list.empty.all",
  mine: "list.empty.mine",
  shared: "list.empty.shared",
} as const satisfies Record<CanvasScope, string>;

function RenameDialog({ item, onClose }: { item: CanvasListItem; onClose: () => void }) {
  const { t } = useTranslation(["canvas", "common"]);
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(item.title);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      // The list does not carry the version: the board is asked for it, so a rename never overwrites a change made since.
      const snapshot = await canvasApi.snapshot(item.id);
      await canvasApi.rename(item.id, title, snapshot.canvas.version);
      await queryClient.invalidateQueries({ queryKey: ["canvases"] });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t("list.rename")} onClose={onClose}>
      <form
        className="w-[min(88vw,420px)] space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input
          title={t("list.nameLabel")}
          value={title}
          maxLength={CANVAS_LIMITS.titleChars}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
        />
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("common:cancel")}
          </Button>
          <Button type="submit" disabled={busy || !title.trim()}>
            {t("list.saveName")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** One canvas in the list: what it is called, whose it is, what you may do, and when it last changed. */
function CanvasRow({
  item,
  onError,
}: {
  item: CanvasListItem;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const visibility = VISIBILITY[item.visibility];
  const VisibilityIcon = visibility.icon;
  const manage = canManage(item.role);
  return (
    <li className={`${listItem} flex flex-wrap items-center gap-3`}>
      <Link
        to="/canvas/$canvasId"
        params={{ canvasId: item.id }}
        className="min-w-0 flex-1 basis-60 hover:underline"
      >
        <span className="block truncate text-sm font-medium">{item.title}</span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <VisibilityIcon size={13} aria-hidden={true} />
            {t(visibility.key)}
          </span>
          {item.role === "owner" ? null : <span>{t("list.by", { name: item.ownerName })}</span>}
          {item.role === "view" ? <span>{t("list.role.view")}</span> : null}
          <span>{t("list.nodes", { count: item.nodes })}</span>
          <span>{t("list.updated", { when: relativeTime(item.updatedAt) })}</span>
        </span>
      </Link>
      {manage ? (
        <span className="flex shrink-0 items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setRenaming(true)}>
            {t("list.rename")}
          </Button>
          <ConfirmButton
            label={t("list.delete")}
            question={t("list.deleteQuestion", { title: item.title })}
            confirmLabel={t("list.deleteConfirm")}
            onConfirm={async () => {
              try {
                await canvasApi.remove(item.id);
                await queryClient.invalidateQueries({ queryKey: ["canvases"] });
              } catch (e) {
                onError(errorMessage(e));
              }
            }}
          />
        </span>
      ) : null}
      {renaming ? <RenameDialog item={item} onClose={() => setRenaming(false)} /> : null}
    </li>
  );
}

/** Every canvas the person owns or was given, newest change first. Its filters are in the address. */
export function CanvasPage({
  search,
  onSearch,
}: {
  search: CanvasSearch;
  onSearch: (next: CanvasSearch, opts?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const navigate = useNavigate();
  const filters = canvasFilters(search);
  // The server searches; what is typed waits for a pause before it asks.
  const asked = useDebounced(filters.q, 250);
  const query = useInfiniteQuery({ ...canvasQueries.list({ scope: filters.scope, q: asked }) });
  const items = flatItems(query.data);
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(false);
  async function create() {
    setCreating(true);
    setError(undefined);
    try {
      const made = await canvasApi.create(t("list.newTitle"));
      await navigate({ to: "/canvas/$canvasId", params: { canvasId: made.id } });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCreating(false);
    }
  }
  return (
    <PageFrame>
      <PageHeader
        icon={SquaresFourIcon}
        title={t("list.title")}
        lede={t("list.intro")}
        actions={
          <Button size="sm" disabled={creating} onClick={() => void create()}>
            <PlusIcon aria-hidden="true" className="size-4" />
            {t("list.new")}
          </Button>
        }
      />
      {error ? <Alert theme="danger">{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label={t("list.scope.label")} className="flex gap-1">
          {CANVAS_SCOPES.map((scope) => (
            <button
              key={scope}
              type="button"
              role="tab"
              aria-selected={filters.scope === scope}
              onClick={() =>
                onSearch(withCanvasSearch(search, { scope: scope === "all" ? undefined : scope }))
              }
              className={`rounded-md px-3 py-1.5 text-sm ${filters.scope === scope ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              {t(SCOPE_KEY[scope])}
            </button>
          ))}
        </div>
        <div className="min-w-48 flex-1 basis-60">
          <Input
            type="search"
            title={t("list.search")}
            value={filters.q}
            onChange={(e) =>
              onSearch(withCanvasSearch(search, { q: e.target.value }), { replace: true })
            }
          />
        </div>
      </div>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <Alert theme="danger">{errorMessage(query.error)}</Alert>
      ) : items.length ? (
        <ul className={list}>
          {items.map((item) => (
            <CanvasRow key={item.id} item={item} onError={setError} />
          ))}
        </ul>
      ) : (
        <Empty>{asked ? t("list.emptySearch", { q: asked }) : t(EMPTY_KEY[filters.scope])}</Empty>
      )}
      <LoadMore
        hasMore={!!query.hasNextPage}
        loading={query.isFetchingNextPage}
        onMore={() => void query.fetchNextPage()}
      />
    </PageFrame>
  );
}

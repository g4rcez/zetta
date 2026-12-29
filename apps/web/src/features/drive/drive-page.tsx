import {
  FileIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  TrashIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";

import { LoadMore } from "@/components/load-more";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { PeoplePicker } from "../bot-sharing/people-picker";
import { formatBytes } from "@/features/server-monitor/format";
import { errorCode, errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { Badge, Choice, Empty, list, listItem, Loading } from "../shared/ui";
import {
  contentUrl,
  driveApi,
  driveQueries,
  uploadFile,
  type DriveNode,
  type DriveVisibility,
} from "./drive-api";
import { withDriveSearch, type DriveSearch } from "./drive-search";

type SetSearch = (next: DriveSearch, how: "push" | "replace") => void;

const VISIBILITY_KEY = {
  private: "drive:visibility.private",
  workspace: "drive:visibility.workspace",
  people: "drive:visibility.people",
} as const satisfies Record<DriveVisibility, string>;

/** What a failed change says, in words a person acts on; the server's own message for anything else. */
const PROBLEM_KEY = {
  NAME_TAKEN: "drive:problem.NAME_TAKEN",
  QUOTA: "drive:problem.QUOTA",
  TOO_LARGE: "drive:problem.TOO_LARGE",
  CYCLE: "drive:problem.CYCLE",
  TOO_DEEP: "drive:problem.TOO_DEEP",
  BAD_NAME: "drive:problem.BAD_NAME",
} as const;
const problemKey = (e: unknown) => {
  const code = errorCode(e) ?? (e as { code?: string }).code ?? "";
  return Object.hasOwn(PROBLEM_KEY, code)
    ? PROBLEM_KEY[code as keyof typeof PROBLEM_KEY]
    : undefined;
};

function Crumbs({ folder }: { folder: string | undefined }) {
  const { t } = useTranslation(["drive"]);
  const detail = useQuery({ ...driveQueries.one(folder ?? ""), enabled: Boolean(folder) });
  const trail = detail.data ? [...detail.data.path, detail.data.node] : [];
  return (
    <nav aria-label={t("crumbs.label")} className="flex flex-wrap items-center gap-1 text-sm">
      <Link
        to="/drive"
        className={folder ? "underline" : "font-medium"}
        aria-current={folder ? undefined : "page"}
      >
        {t("crumbs.top")}
      </Link>
      {trail.map((n, i) => (
        <span key={n.id} className="flex items-center gap-1">
          <span aria-hidden="true">/</span>
          {i === trail.length - 1 ? (
            <span aria-current="page" className="font-medium">
              {n.name}
            </span>
          ) : (
            <Link to="/drive" search={withDriveSearch({}, { folder: n.id })} className="underline">
              {n.name}
            </Link>
          )}
        </span>
      ))}
      {folder && detail.isError && (
        <span className="text-muted-foreground">{t("crumbs.unavailable")}</span>
      )}
    </nav>
  );
}

type RowProps = {
  node: DriveNode;
  mine: boolean;
  trash: boolean;
  showOwner: boolean;
  onAction: (kind: "rename" | "move" | "share", node: DriveNode) => void;
  onRun: (work: () => Promise<unknown>) => void;
};
function NodeRow({ node, mine, trash, showOwner, onAction, onRun }: RowProps) {
  const { t } = useTranslation(["drive", "common"]);
  const Icon =
    node.kind === "folder" ? FolderIcon : node.format === "document" ? FileTextIcon : FileIcon;
  /** A Markdown or text file of the person's can become a document edited together. */
  const plainText =
    node.format === "file" && (node.artifactKind === "markdown" || node.artifactKind === "text");
  const name =
    node.kind === "folder" && !trash ? (
      <Link
        to="/drive"
        search={withDriveSearch({}, { folder: node.id })}
        className="truncate font-medium underline-offset-2 hover:underline"
      >
        {node.name}
      </Link>
    ) : node.format === "document" && !trash ? (
      <Link
        to="/drive/doc/$nodeId"
        params={{ nodeId: node.id }}
        className="truncate font-medium underline-offset-2 hover:underline"
      >
        {node.name}
      </Link>
    ) : node.kind === "file" && !trash ? (
      <a
        href={contentUrl(node.id)}
        target="_blank"
        rel="noopener noreferrer"
        className="truncate font-medium underline-offset-2 hover:underline"
      >
        {node.name}
      </a>
    ) : (
      <span className="truncate font-medium">{node.name}</span>
    );
  return (
    <li className={`${listItem} flex flex-wrap items-center justify-between gap-x-6 gap-y-2`}>
      <span className="flex min-w-0 flex-1 basis-64 items-center gap-2.5">
        <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          {name}
          <span className="block text-xs text-muted-foreground">
            {[
              showOwner && !mine ? node.ownerName : undefined,
              node.kind === "file" ? formatBytes(node.sizeBytes) : undefined,
              relativeTime(node.deletedAt ?? node.updatedAt),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {node.format === "document" && !trash && <Badge tone="neutral">{t("doc.badge")}</Badge>}
        {node.visibility !== "private" && !trash && (
          <Badge tone="neutral">{t(VISIBILITY_KEY[node.visibility])}</Badge>
        )}
      </span>
      {mine && (
        <span className="flex shrink-0 flex-wrap items-center gap-1.5">
          {trash ? (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onRun(() => driveApi.restore(node.id))}
              >
                {t("row.restore")}
                <span className="sr-only"> {node.name}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onRun(() => driveApi.purge(node.id))}
              >
                {t("row.purge")}
                <span className="sr-only"> {node.name}</span>
              </Button>
            </>
          ) : (
            <>
              {plainText && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onRun(() => driveApi.makeDoc(node.id))}
                >
                  {t("doc.makeDoc")}
                  <span className="sr-only"> {node.name}</span>
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => onAction("rename", node)}>
                {t("row.rename")}
                <span className="sr-only"> {node.name}</span>
              </Button>
              <Button size="sm" variant="outline" onClick={() => onAction("move", node)}>
                {t("row.move")}
                <span className="sr-only"> {node.name}</span>
              </Button>
              <Button size="sm" variant="outline" onClick={() => onAction("share", node)}>
                {t("row.share")}
                <span className="sr-only"> {node.name}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onRun(() => driveApi.remove(node.id))}
              >
                {t("row.delete")}
                <span className="sr-only"> {node.name}</span>
              </Button>
            </>
          )}
        </span>
      )}
    </li>
  );
}

type NameFormProps = {
  label: string;
  initial: string;
  submit: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
};
function NameForm({ label, initial, submit, onSubmit, onCancel }: NameFormProps) {
  const { t } = useTranslation(["common"]);
  const [name, setName] = useState(initial);
  const go = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onSubmit(name.trim());
  };
  return (
    <form onSubmit={go} className="flex flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1 basis-64">
        <Input
          title={label}
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </div>
      <Button type="submit" disabled={!name.trim()}>
        {submit}
      </Button>
      <Button type="button" variant="ghost" onClick={onCancel}>
        {t("common:cancel")}
      </Button>
    </form>
  );
}

type MoveProps = {
  node: DriveNode;
  mineId: string | undefined;
  onMove: (parentId: string | null) => void;
  onCancel: () => void;
};
function MovePicker({ node, mineId, onMove, onCancel }: MoveProps) {
  const { t } = useTranslation(["drive", "common"]);
  const [at, setAt] = useState<string | null>(null);
  const here = useQuery({ ...driveQueries.one(at ?? ""), enabled: Boolean(at) });
  const folders = useInfiniteQuery(driveQueries.folders(at));
  const rows = flatItems(folders.data).filter(
    (n) => n.kind === "folder" && n.ownerUserId === mineId && n.id !== node.id,
  );
  return (
    <div className="space-y-2" role="group" aria-label={t("move.label", { name: node.name })}>
      <p className="text-sm">
        {t("move.into", { place: at ? (here.data?.node.name ?? "…") : t("crumbs.top") })}
      </p>
      <ul className="space-y-1">
        {at && (
          <li>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setAt(here.data?.node.parentId ?? null)}
            >
              {t("move.up")}
            </Button>
          </li>
        )}
        {rows.map((f) => (
          <li key={f.id}>
            <Button size="sm" variant="outline" onClick={() => setAt(f.id)}>
              <FolderIcon aria-hidden="true" className="size-4" />
              {f.name}
            </Button>
          </li>
        ))}
        {folders.data && rows.length === 0 && (
          <li className="text-xs text-muted-foreground">{t("move.noFolders")}</li>
        )}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={at === node.parentId} onClick={() => onMove(at)}>
          {t("move.here")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common:cancel")}
        </Button>
      </div>
    </div>
  );
}

/** What a person a document is shared with may do: read it, or write in it too. */
function ShareRole({
  name,
  edit,
  onChange,
}: {
  name: string;
  edit: boolean;
  onChange: (edit: boolean) => void;
}) {
  const { t } = useTranslation(["drive"]);
  return (
    <Select
      title={t("share.editorLabel", { name })}
      hiddenLabel
      container="w-36"
      required={false}
      value={edit ? "edit" : "read"}
      onChange={(e) => onChange(e.target.value === "edit")}
      options={[
        { value: "read", label: t("share.canRead") },
        { value: "edit", label: t("share.canEdit") },
      ]}
    />
  );
}

type ShareProps = {
  node: DriveNode;
  onSave: (v: DriveVisibility, ids?: string[], editorIds?: string[]) => void;
  onCancel: () => void;
};
function ShareForm({ node, onSave, onCancel }: ShareProps) {
  const { t } = useTranslation(["drive", "common"]);
  const detail = useQuery(driveQueries.one(node.id));
  const [visibility, setVisibility] = useState<DriveVisibility>(node.visibility);
  const [picked, setPicked] = useState<string[] | undefined>();
  const [editors, setEditors] = useState<string[] | undefined>();
  if (!detail.data) return <Loading />;
  const saved = detail.data.people;
  const ids = picked ?? saved.map((p) => p.id);
  const editing = (editors ?? saved.filter((p) => p.role === "edit").map((p) => p.id)).filter(
    (id) => ids.includes(id),
  );
  const document = node.format === "document";
  const people = visibility === "people";
  return (
    <div className="space-y-3">
      <div
        role="radiogroup"
        aria-label={t("share.label", { name: node.name })}
        className="grid gap-3 sm:grid-cols-3"
      >
        {(["private", "people", "workspace"] as const).map((v) => (
          <Choice
            key={v}
            name="drive-visibility"
            value={v}
            checked={visibility === v}
            onSelect={() => setVisibility(v)}
            title={t(`share.${v}`)}
          >
            {t(`share.${v}Hint`)}
          </Choice>
        ))}
      </div>
      {people && (
        <PeoplePicker
          chosen={ids}
          onChange={setPicked}
          saved={saved.map((p) => ({ userId: p.id, name: p.name }))}
          hideYou
          trailing={
            document
              ? (userId) => (
                  <ShareRole
                    name={saved.find((p) => p.id === userId)?.name ?? ""}
                    edit={editing.includes(userId)}
                    onChange={(edit) =>
                      setEditors(edit ? [...editing, userId] : editing.filter((x) => x !== userId))
                    }
                  />
                )
              : undefined
          }
        />
      )}
      {node.kind === "folder" && (
        <p className="text-xs text-muted-foreground">{t("share.folderNote")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={people && ids.length === 0}
          onClick={() => onSave(visibility, people ? ids : undefined, people ? editing : undefined)}
        >
          {t("share.save")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common:cancel")}
        </Button>
      </div>
    </div>
  );
}

type Action =
  | { kind: "folder" }
  | { kind: "doc" }
  | { kind: "rename" | "move" | "share"; node: DriveNode };

/**
 * Drive: the workspace's folders and files. The open folder, the search and the trash are in the address. A person changes only what is
 * theirs; what others share with them can be opened.
 */
export function DrivePage({
  search,
  setSearch,
  viewerId,
}: {
  search: DriveSearch;
  setSearch: SetSearch;
  /** Who is looking: what is theirs can be changed. Unknown while the session loads. */
  viewerId: string | undefined;
}) {
  const { t } = useTranslation(["drive"]);
  const me = viewerId;
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [action, setAction] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery(
    driveQueries.list(search),
  );
  const nodes = flatItems(data);
  const trash = search.trash === "1";
  const searching = Boolean(search.q);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
      setAction(undefined);
    } catch (e) {
      const key = problemKey(e);
      setProblem(key ? t(key) : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (!files.length) return;
    await run(async () => {
      for (const file of files) await uploadFile(file, search.folder ?? null);
    });
  };

  return (
    <PageFrame width="column">
      <PageHeader
        icon={FolderIcon}
        title={t("page.title")}
        lede={t("page.lede")}
        actions={
          trash ? null : (
            <>
              <input
                ref={input}
                type="file"
                multiple
                className="sr-only"
                aria-label={t("upload.choose")}
                onChange={(e) => void choose(e)}
              />
              <Button variant="outline" disabled={busy} onClick={() => setAction({ kind: "doc" })}>
                <FileTextIcon aria-hidden="true" className="size-4" />
                {t("doc.new")}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setAction({ kind: "folder" })}
              >
                <FolderPlusIcon aria-hidden="true" className="size-4" />
                {t("folder.new")}
              </Button>
              <Button disabled={busy} onClick={() => input.current?.click()}>
                <UploadSimpleIcon aria-hidden="true" className="size-4" />
                {busy ? t("upload.uploading") : t("upload.choose")}
              </Button>
            </>
          )
        }
      />
      <section aria-label={t("filter.region")} className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-64">
            {trash ? null : (
              <Input
                title={t("filter.search")}
                name="q"
                type="search"
                value={search.q ?? ""}
                onChange={(e) =>
                  setSearch(withDriveSearch(search, { q: e.target.value }), "replace")
                }
              />
            )}
          </div>
          <Button
            size="sm"
            variant={trash ? "default" : "outline"}
            aria-pressed={trash}
            onClick={() => setSearch(trash ? {} : { trash: "1" }, "push")}
          >
            <TrashIcon aria-hidden="true" className="size-4" />
            {t("trash.toggle")}
          </Button>
        </div>
        {!trash && !searching && <Crumbs folder={search.folder} />}
        {trash && <p className="text-xs text-muted-foreground">{t("trash.note")}</p>}
      </section>
      {action && (
        <section
          aria-label={t("action.region")}
          className="space-y-2 rounded-xl border bg-card p-4"
        >
          {action.kind === "doc" ? (
            <NameForm
              label={t("doc.newName")}
              initial=""
              submit={t("doc.create")}
              onCancel={() => setAction(undefined)}
              onSubmit={(name) =>
                void run(async () => {
                  const { node } = await driveApi.createDoc(search.folder ?? null, name);
                  await navigate({ to: "/drive/doc/$nodeId", params: { nodeId: node.id } });
                })
              }
            />
          ) : action.kind === "folder" ? (
            <NameForm
              label={t("folder.name")}
              initial=""
              submit={t("folder.create")}
              onCancel={() => setAction(undefined)}
              onSubmit={(name) =>
                void run(() => driveApi.createFolder(search.folder ?? null, name))
              }
            />
          ) : action.kind === "rename" ? (
            <NameForm
              label={t("row.newName")}
              initial={action.node.name}
              submit={t("row.rename")}
              onCancel={() => setAction(undefined)}
              onSubmit={(name) => void run(() => driveApi.rename(action.node.id, name))}
            />
          ) : action.kind === "move" ? (
            <MovePicker
              node={action.node}
              mineId={me}
              onCancel={() => setAction(undefined)}
              onMove={(parent) => void run(() => driveApi.move(action.node.id, parent))}
            />
          ) : (
            <ShareForm
              node={action.node}
              onCancel={() => setAction(undefined)}
              onSave={(v, ids, editorIds) =>
                void run(() => driveApi.share(action.node.id, v, ids, editorIds))
              }
            />
          )}
        </section>
      )}
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {t("page.loadError")}
        </p>
      ) : !data ? (
        <Loading />
      ) : nodes.length === 0 ? (
        <Empty>
          {trash ? t("trash.empty") : searching ? t("page.emptySearch") : t("page.empty")}
        </Empty>
      ) : (
        <>
          <ul className={list}>
            {nodes.map((node) => (
              <NodeRow
                key={node.id}
                node={node}
                mine={node.ownerUserId === me}
                trash={trash}
                showOwner={searching || !search.folder}
                onAction={(kind, n) => setAction({ kind, node: n })}
                onRun={(work) => void run(work)}
              />
            ))}
          </ul>
          <LoadMore
            hasMore={Boolean(hasNextPage)}
            loading={isFetchingNextPage}
            onMore={() => void fetchNextPage()}
            label={t("page.loadMore")}
          />
        </>
      )}
    </PageFrame>
  );
}

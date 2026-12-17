import {
  ArrowLeftIcon,
  ClockCounterClockwiseIcon,
  DownloadSimpleIcon,
  FileTextIcon,
} from "@phosphor-icons/react";
import { Prec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";

import { Editor } from "@/components/editor/editor";
import { PageFrame, PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { Badge, Empty, Loading } from "../shared/ui";
import { contentUrl, docSocketUrl, driveApi, driveQueries } from "./drive-api";
import { createDocSync, type DocSync, type SyncStatus } from "./doc-sync";
import { withDriveSearch } from "./drive-search";
import type { DocErrorCode, DocRole } from "@zetta/core/drive-doc";

/** The colour of a person's cursor for the others: the same person is the same colour on every screen. */
const PALETTE = [
  "#d9480f",
  "#1c7ed6",
  "#2f9e44",
  "#ae3ec9",
  "#e67700",
  "#0b7285",
  "#c2255c",
  "#5c940d",
];
export function cursorColor(userId: string) {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  return PALETTE[hash % PALETTE.length]!;
}

type Live = {
  sync: DocSync | undefined;
  status: SyncStatus;
  role: DocRole;
  ready: boolean;
  problem: DocErrorCode | undefined;
};
/**
 * The page's connection to a document: opened when the page opens and closed when it goes. When the server refuses an edit that cannot
 * be kept, the connection is made again from the server's text (`reset`).
 */
function useDocSync(nodeId: string, who: { id: string; name: string } | undefined): Live {
  const [live, setLive] = useState<Live>({
    sync: undefined,
    status: "connecting",
    role: "read",
    ready: false,
    problem: undefined,
  });
  const [generation, setGeneration] = useState(0);
  const whoId = who?.id;
  const whoName = who?.name;
  useEffect(() => {
    if (!whoId) return;
    const color = cursorColor(whoId);
    const sync = createDocSync({
      url: () => docSocketUrl(nodeId),
      user: { name: whoName ?? "", color, colorLight: `${color}33` },
      onStatus: (status) => setLive((l) => ({ ...l, status })),
      onRole: (role) => setLive((l) => ({ ...l, role })),
      onReady: () => setLive((l) => ({ ...l, ready: true, problem: undefined })),
      onError: (problem) => setLive((l) => ({ ...l, problem })),
      onReset: () => setGeneration((g) => g + 1),
    });
    setLive({ sync, status: "connecting", role: "read", ready: false, problem: undefined });
    sync.start();
    return () => sync.stop();
  }, [nodeId, whoId, whoName, generation]);
  return live;
}

/** Who else has the document open, by the names they gave the others. */
function usePeers(sync: DocSync | undefined) {
  const [names, setNames] = useState<{ id: number; name: string; color: string }[]>([]);
  useEffect(() => {
    if (!sync) return;
    const read = () =>
      setNames(
        [...sync.awareness.getStates()]
          .filter(([id]) => id !== sync.doc.clientID)
          .flatMap(([id, state]) => {
            const user = (state as { user?: { name?: string; color?: string } }).user;
            return user?.name ? [{ id, name: user.name, color: user.color ?? "#888" }] : [];
          }),
      );
    read();
    sync.awareness.on("change", read);
    return () => sync.awareness.off("change", read);
  }, [sync]);
  return names;
}

const STATUS_KEY = {
  connecting: "drive:doc.status.connecting",
  live: "drive:doc.status.live",
  offline: "drive:doc.status.offline",
  denied: "drive:doc.status.denied",
} as const satisfies Record<SyncStatus, string>;

const PROBLEM_KEY = {
  READ_ONLY: "drive:doc.problem.READ_ONLY",
  TOO_LARGE: "drive:doc.problem.TOO_LARGE",
  INVALID: "drive:doc.problem.INVALID",
  RATE_LIMITED: "drive:doc.problem.RATE_LIMITED",
} as const satisfies Record<DocErrorCode, string>;

/** The editor, bound to the document: it starts from the text the server sent, and every change is a change of the shared text. */
function DocEditor({ sync, role, name }: { sync: DocSync; role: DocRole; name: string }) {
  const { t } = useTranslation(["drive"]);
  const extensions = useMemo(
    () => [yCollab(sync.text, sync.awareness), Prec.highest(keymap.of(yUndoManagerKeymap))],
    [sync],
  );
  return (
    // Plain on purpose: a shared document is its own text. The text box's mention picker would add links to bots into what everyone reads.
    <Editor
      defaultValue={sync.text.toString()}
      extensions={extensions}
      disabled={role === "read"}
      attributes={{ "data-readable": "true" }}
      rows={24}
      aria-label={t("doc.editor", { name })}
      resizable
    />
  );
}

function HistoryPanel({ nodeId, canRestore }: { nodeId: string; canRestore: boolean }) {
  const { t } = useTranslation(["drive"]);
  const list = useQuery(driveQueries.revisions(nodeId));
  const [problem, setProblem] = useState<string>();
  const restore = async (number: number) => {
    setProblem(undefined);
    try {
      await driveApi.restoreRevision(nodeId, number);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };
  return (
    <section
      aria-label={t("doc.history.title")}
      className="space-y-2 rounded-xl border bg-card p-4"
    >
      <h3 className="text-sm font-medium">{t("doc.history.title")}</h3>
      <p className="text-xs text-muted-foreground">{t("doc.history.note")}</p>
      {!list.data ? (
        <Loading />
      ) : (
        <ul className="space-y-1">
          {list.data.items.map((r) => (
            <li
              key={r.number}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <span>
                {t("doc.history.row", {
                  number: r.number,
                  when: relativeTime(r.createdAt),
                  who: r.authorName ?? t("doc.history.together"),
                })}
              </span>
              {canRestore && (
                <Button size="sm" variant="outline" onClick={() => void restore(r.number)}>
                  {t("doc.history.restore")}
                  <span className="sr-only"> {r.number}</span>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </section>
  );
}

/**
 * One document of the drive, edited together: the text is shared with everyone who has it open, each edit reaches the others as it is
 * typed, and where each person is shows in the text. The right to edit is the owner's and the editors'; the others read it live.
 */
export function DocPage({
  nodeId,
  viewer,
}: {
  nodeId: string;
  /** Who is looking: their name is what the others see beside their cursor. Unknown while the session loads. */
  viewer: { id: string; name: string } | undefined;
}) {
  const { t } = useTranslation(["drive"]);
  const info = useQuery(driveQueries.doc(nodeId));
  const detail = useQuery(driveQueries.one(nodeId));
  const live = useDocSync(nodeId, viewer);
  const peers = usePeers(live.sync);
  const [history, setHistory] = useState(false);
  const name = detail.data?.node.name ?? "";
  const parent = detail.data?.node.parentId ?? undefined;

  if (info.isError)
    return (
      <PageFrame width="column">
        <Empty>
          <p>{t("doc.unavailable")}</p>
          <p className="mt-2">
            <Link to="/drive" className="underline">
              {t("doc.back")}
            </Link>
          </p>
        </Empty>
      </PageFrame>
    );
  return (
    <PageFrame width="column">
      <PageHeader
        icon={FileTextIcon}
        title={name || t("doc.title")}
        lede={t(STATUS_KEY[live.status])}
        actions={
          <>
            <Link
              to="/drive"
              search={withDriveSearch({}, { folder: parent })}
              className="inline-flex items-center gap-1.5 text-sm underline"
            >
              <ArrowLeftIcon aria-hidden="true" className="size-4" />
              {t("doc.back")}
            </Link>
            <Button variant="outline" onClick={() => setHistory((v) => !v)} aria-pressed={history}>
              <ClockCounterClockwiseIcon aria-hidden="true" className="size-4" />
              {t("doc.history.toggle")}
            </Button>
            <a
              href={contentUrl(nodeId, true)}
              className="inline-flex items-center gap-1.5 text-sm underline"
            >
              <DownloadSimpleIcon aria-hidden="true" className="size-4" />
              {t("doc.download")}
            </a>
          </>
        }
      />
      {live.status === "denied" ? (
        <Empty>{t("doc.denied")}</Empty>
      ) : (
        <>
          <div
            className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
            aria-live="polite"
          >
            {live.role === "read" && live.ready && (
              <Badge tone="neutral">{t("doc.readOnly")}</Badge>
            )}
            {peers.length > 0 && <span>{t("doc.here")}</span>}
            {peers.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full"
                  style={{ background: p.color }}
                />
                {p.name}
              </span>
            ))}
            {live.problem && (
              <span role="alert" className="text-destructive">
                {t(PROBLEM_KEY[live.problem])}
              </span>
            )}
          </div>
          {live.sync && live.ready ? (
            <DocEditor key={live.sync.doc.guid} sync={live.sync} role={live.role} name={name} />
          ) : (
            <Loading />
          )}
          {history && <HistoryPanel nodeId={nodeId} canRestore={live.role === "edit"} />}
        </>
      )}
    </PageFrame>
  );
}

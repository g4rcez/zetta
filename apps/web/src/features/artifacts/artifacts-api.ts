import { queryOptions } from "@tanstack/react-query";

import { intlLocale, t } from "@/i18n";
import { serverOrigin } from "@/lib/server-origin";
import { callPage, pageInfiniteOptions } from "../../lib/page";
import { call } from "../chat/chat-client";
import type { ArtifactLook } from "./look";

export const ARTIFACT_KINDS = [
  { kind: "html", labelKey: "artifacts:kind.html" },
  { kind: "markdown", labelKey: "artifacts:kind.markdown" },
  { kind: "text", labelKey: "artifacts:kind.text" },
  { kind: "code", labelKey: "artifacts:kind.code" },
  { kind: "csv", labelKey: "artifacts:kind.csv" },
  { kind: "json", labelKey: "artifacts:kind.json" },
  { kind: "image", labelKey: "artifacts:kind.image" },
  { kind: "video", labelKey: "artifacts:kind.video" },
  { kind: "audio", labelKey: "artifacts:kind.audio" },
  { kind: "pdf", labelKey: "artifacts:kind.pdf" },
  { kind: "zip", labelKey: "artifacts:kind.zip" },
  { kind: "binary", labelKey: "artifacts:kind.binary" },
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]["kind"];
export const kindLabel = (k: ArtifactKind) =>
  t(ARTIFACT_KINDS.find((x) => x.kind === k)?.labelKey ?? "artifacts:kind.binary");

/** The other formats an artifact can be downloaded in. The server offers only the ones that work for the file. */
export const EXPORT_FORMATS = ["docx", "pptx", "pdf"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export type Artifact = {
  id: string;
  title: string;
  description: string;
  fileName: string;
  mimeType: string;
  kind: ArtifactKind;
  size: number;
  botId: string | null;
  conversationId: string | null;
  routineRunId: string | null;
  pinnedAt: string | null;
  createdAt: string;
  /** Only on one artifact read by id: the formats it converts to, and its own look. A list row has neither. */
  downloads?: ExportFormat[];
  look?: ArtifactLook | null;
};
export type ArtifactSort = "recent" | "oldest" | "largest";
export type ArtifactFilter = {
  bot?: string | undefined;
  kind?: ArtifactKind | undefined;
  q?: string | undefined;
  /** Newest first when absent. */
  sort?: Exclude<ArtifactSort, "recent"> | undefined;
};
export type ArtifactUsage = { used: number; quota: number };
/** What the list is asked for, on top of the page's filters. */
export type ArtifactListFilter = ArtifactFilter & {
  /** `latest` is one row per file with `olderCount`; `files` (the default) is every row. */
  view?: "files" | "latest";
  /** The other versions of this artifact's file. */
  versionsOf?: string;
  /** `mixed` does not put pinned artifacts first. */
  pins?: "mixed";
};
export type ListedArtifact = Artifact & { olderCount?: number };

const listParams = (f: ArtifactListFilter) => ({
  botId: f.bot,
  kind: f.kind,
  q: f.q,
  sort: f.sort,
  view: f.view,
  versionsOf: f.versionsOf,
  pins: f.pins,
});

export const artifactsApi = {
  /** The first page. */
  list: (f: ArtifactListFilter = {}) => callPage<ListedArtifact>("/api/artifacts", listParams(f)),
  get: (id: string) => call<{ artifact: Artifact }>(`/api/artifacts/${id}`).then((r) => r.artifact),
  remove: (id: string) => call(`/api/artifacts/${id}`, "DELETE"),
  pin: (id: string, pinned: boolean) =>
    call<{ artifact: Artifact }>(`/api/artifacts/${id}`, "PATCH", { pinned }).then(
      (r) => r.artifact,
    ),
  usage: () => call<ArtifactUsage>("/api/artifacts/usage"),
};

/** Every key starts with "artifacts": one invalidation after a pin or a delete refreshes the list, the item and the usage. */
export const artifactsQueries = {
  list: (f: ArtifactListFilter) =>
    pageInfiniteOptions<ListedArtifact>(
      [
        "artifacts",
        "list",
        {
          bot: f.bot ?? null,
          kind: f.kind ?? null,
          q: f.q ?? "",
          sort: f.sort ?? null,
          view: f.view ?? null,
          versionsOf: f.versionsOf ?? null,
        },
      ],
      "/api/artifacts",
      listParams(f),
    ),
  detail: (id: string) =>
    queryOptions({ queryKey: ["artifacts", id], queryFn: () => artifactsApi.get(id) }),
  usage: () =>
    queryOptions({ queryKey: ["artifacts", "usage"], queryFn: () => artifactsApi.usage() }),
};

/** The file itself. `download` makes the server answer with an attachment. */
export const contentUrl = (id: string, download = false) =>
  new URL(`/api/artifacts/${id}/content${download ? "?download=1" : ""}`, serverOrigin()).href;
/** The artifact converted to another format, as an attachment. */
export const exportUrl = (id: string, format: ExportFormat) =>
  new URL(`/api/artifacts/${id}/export/${format}`, serverOrigin()).href;
export const fetchContent = async (id: string) => {
  const r = await fetch(contentUrl(id), { credentials: "include" });
  if (!r.ok) throw new Error("unavailable");
  return r;
};

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  const digits = n < 10 ? 1 : 0;
  const shown = Number(n.toFixed(digits)).toLocaleString(intlLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  });
  return `${shown} ${units[i]}`;
}

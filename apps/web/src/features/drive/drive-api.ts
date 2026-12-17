import { queryOptions } from "@tanstack/react-query";

import { pageInfiniteOptions } from "@/lib/page";
import { serverOrigin } from "@/lib/server-origin";
import { withWorkspace } from "@/lib/workspace-scope";
import { queryClient } from "@/lib/query-client";
import { call } from "../chat/chat-client";
import { driveQuery, type DriveSearch } from "./drive-search";

export type DriveVisibility = "private" | "workspace" | "people";

/** One row of a folder, a search or the trash (apps/server/src/modules/drive/service.ts `list`). */
export type DriveNode = {
  id: string;
  parentId: string | null;
  kind: "folder" | "file";
  /** A file that is a document edited together has its own page. */
  format: "folder" | "file" | "document";
  name: string;
  ownerUserId: string;
  ownerName: string;
  visibility: DriveVisibility;
  sizeBytes: number;
  mimeType: string | null;
  artifactKind: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type DriveDetail = {
  node: DriveNode;
  /** The folders above it that the person can see, the top first. */
  path: { id: string; name: string }[];
  people: { id: string; name: string; role: "read" | "edit" }[];
};
/** One kept text of a document. */
export type DocRevision = {
  number: number;
  createdAt: string;
  bytes: number;
  authorName: string | null;
};

export const driveKey = ["drive"] as const;

export const driveQueries = {
  list: (search: DriveSearch) =>
    pageInfiniteOptions<DriveNode>([...driveKey, "list", search], "/api/drive", driveQuery(search)),
  /** A folder's own record and the trail above it. */
  one: (id: string) =>
    queryOptions({
      queryKey: [...driveKey, "one", id],
      queryFn: () => call<DriveDetail>(`/api/drive/${id}`),
    }),
  /** What the person may do in a document: edit, or read. */
  doc: (id: string) =>
    queryOptions({
      queryKey: [...driveKey, "doc", id],
      queryFn: () => call<{ node: DriveNode; role: "edit" | "read" }>(`/api/drive/${id}/doc`),
      retry: false,
    }),
  revisions: (id: string) =>
    queryOptions({
      queryKey: [...driveKey, "revisions", id],
      queryFn: () => call<{ items: DocRevision[] }>(`/api/drive/${id}/doc/revisions`),
    }),
  /** The folders of one place, for the picker that moves a node. */
  folders: (parent: string | null) =>
    pageInfiniteOptions<DriveNode>(
      [...driveKey, "folders", parent ?? "top"],
      "/api/drive",
      parent ? { parent } : {},
    ),
};

const changed = () => queryClient.invalidateQueries({ queryKey: driveKey });
const send = async <T>(path: string, method: string, body?: object) => {
  const r = await call<T>(path, method, body);
  await changed();
  return r;
};

export const driveApi = {
  createFolder: (parentId: string | null, name: string) =>
    send<{ node: DriveNode }>("/api/drive/folders", "POST", { parentId, name }),
  rename: (id: string, name: string) =>
    send<{ node: DriveNode }>(`/api/drive/${id}`, "PATCH", { name }),
  move: (id: string, parentId: string | null) =>
    send<{ node: DriveNode }>(`/api/drive/${id}/move`, "POST", { parentId }),
  share: (id: string, visibility: DriveVisibility, userIds?: string[], editorIds?: string[]) =>
    send<{ node: DriveNode }>(`/api/drive/${id}/share`, "POST", {
      visibility,
      ...(userIds ? { userIds } : {}),
      ...(editorIds?.length ? { editorIds } : {}),
    }),
  createDoc: (parentId: string | null, name: string) =>
    send<{ node: DriveNode }>("/api/drive/docs", "POST", { parentId, name }),
  makeDoc: (id: string) => send<{ node: DriveNode }>(`/api/drive/${id}/doc`, "POST", {}),
  restoreRevision: (id: string, number: number) =>
    send<{ changed: boolean }>(`/api/drive/${id}/doc/revisions/${number}/restore`, "POST", {}),
  remove: (id: string) => send<{ count: number }>(`/api/drive/${id}`, "DELETE"),
  restore: (id: string) => send<{ node: DriveNode }>(`/api/drive/${id}/restore`, "POST", {}),
  purge: (id: string) => send<{ count: number }>(`/api/drive/${id}/purge`, "DELETE"),
};

/** A file as the raw body (the browser streams it), so a large one is never held in memory. */
export async function uploadFile(file: File, parent: string | null) {
  const query = new URLSearchParams({ fileName: file.name, ...(parent ? { parent } : {}) });
  const response = await fetch(new URL(`/api/drive/files?${query}`, serverOrigin()), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      | { error?: { code?: string; message?: string } }
      | undefined;
    throw Object.assign(new Error(body?.error?.message ?? "UPLOAD_FAILED"), {
      code: body?.error?.code ?? "UPLOAD_FAILED",
    });
  }
  await changed();
  return ((await response.json()) as { node: DriveNode }).node;
}

/** The address of a document's socket. A socket cannot carry the workspace header, so it goes in the address. */
export function docSocketUrl(id: string): string {
  const url = withWorkspace(new URL(`/api/drive/${id}/doc/live`, serverOrigin()));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/** Where a file's bytes are, to open or download. */
export const contentUrl = (id: string, download = false) =>
  new URL(`/api/drive/${id}/content${download ? "?download=1" : ""}`, serverOrigin()).href;

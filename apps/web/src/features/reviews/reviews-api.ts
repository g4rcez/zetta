import { queryOptions } from "@tanstack/react-query";

import { serverOrigin } from "@/lib/server-origin";
import { callPage, pageInfiniteOptions } from "@/lib/page";
import { call } from "../chat/chat-client";
import type { NoteAnchor } from "./anchors";
import { reviewsQuery, type ReviewsSearch } from "./reviews-search";

export type ReviewKind = "video" | "image";
export type ReviewStatus = "draft" | "in_review" | "changes_requested" | "approved";

/** One row of the list (apps/server/src/modules/reviews/service.ts `list`). */
export type ReviewRow = {
  id: string;
  title: string;
  kind: ReviewKind;
  status: ReviewStatus;
  botId: string | null;
  projectId: string | null;
  taskId: string | null;
  currentVersionId: string | null;
  /** The file of the current version. */
  artifactId: string | null;
  openNotes: number;
  versions: number;
  createdAt: string;
  updatedAt: string;
};

export type ReviewVersion = {
  id: string;
  number: number;
  changeNote: string;
  artifactId: string;
  createdAt: string;
  fileName: string;
  mimeType: string;
  size: number;
};

export type ReviewNote = {
  id: string;
  versionId: string;
  authorKind: "person" | "bot" | "external";
  authorName: string | null;
  anchorKind: NoteAnchor["kind"];
  timeMs: number | null;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  body: string;
  status: "open" | "resolved";
  createdAt: string;
};

export type ReviewDetail = {
  review: Omit<ReviewRow, "openNotes" | "versions" | "artifactId" | "currentVersionId"> & {
    currentVersionId: string | null;
  };
  versions: ReviewVersion[];
  notes: ReviewNote[];
};

/** The anchor a stored note has, as the player reads it. */
export function anchorOfNote(
  n: Pick<ReviewNote, "anchorKind" | "timeMs" | "x" | "y" | "w" | "h">,
): NoteAnchor {
  const at = n.timeMs === null ? {} : { timeMs: n.timeMs };
  switch (n.anchorKind) {
    case "time":
      return { kind: "time", timeMs: n.timeMs ?? 0 };
    case "point":
      return { kind: "point", x: n.x ?? 0, y: n.y ?? 0, ...at };
    case "region":
      return { kind: "region", x: n.x ?? 0, y: n.y ?? 0, w: n.w ?? 0, h: n.h ?? 0, ...at };
    default:
      return { kind: "none" };
  }
}

export const reviewQueries = {
  list: (search: ReviewsSearch) =>
    pageInfiniteOptions<ReviewRow>(
      ["reviews", "list", search],
      "/api/reviews",
      reviewsQuery(search),
    ),
  one: (id: string) =>
    queryOptions({
      queryKey: ["reviews", "one", id],
      queryFn: () => call<ReviewDetail>(`/api/reviews/${id}`),
    }),
  waiting: () =>
    queryOptions({
      queryKey: ["reviews", "waiting"],
      queryFn: async () => (await call<{ waiting: number }>("/api/reviews/waiting")).waiting,
    }),
};

export const firstPage = (search: ReviewsSearch) =>
  callPage<ReviewRow>("/api/reviews", reviewsQuery(search));

/** The bytes of a file, to play or show. */
export const fileUrl = (artifactId: string) =>
  new URL(`/api/artifacts/${artifactId}/content`, serverOrigin()).href;

export const decide = (id: string, decision: "approve" | "changes") =>
  call<{ review: ReviewDetail["review"] }>(`/api/reviews/${id}/decision`, "POST", { decision });
export const addNote = (
  id: string,
  body: { body: string; anchor: NoteAnchor; versionId?: string },
) => call<{ note: ReviewNote }>(`/api/reviews/${id}/notes`, "POST", body);
export const setNoteStatus = (id: string, noteId: string, status: "open" | "resolved") =>
  call<{ note: ReviewNote }>(`/api/reviews/${id}/notes/${noteId}`, "PATCH", { status });
export const removeNote = (id: string, noteId: string) =>
  call<{ ok: true }>(`/api/reviews/${id}/notes/${noteId}`, "DELETE");
export const removeReview = (id: string) => call<{ ok: true }>(`/api/reviews/${id}`, "DELETE");
export const addVersion = (id: string, body: { artifactId: string; changeNote?: string }) =>
  call<unknown>(`/api/reviews/${id}/versions`, "POST", body);
export const createReview = (body: { artifactId: string; title?: string }) =>
  call<{ review: { id: string } }>("/api/reviews", "POST", body);

/**
 * Sends a file the person chose to Artifacts, as the raw body so a large video streams from disk and never sits in memory, and returns
 * its artifact. The server answers 413 for a file that is too large or does not fit their storage.
 */
export async function uploadFile(file: File): Promise<{ id: string; kind: string }> {
  const query = new URLSearchParams({ fileName: file.name });
  const response = await fetch(new URL(`/api/artifacts?${query}`, serverOrigin()), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      | { error?: { code?: string } }
      | undefined;
    throw Object.assign(new Error(body?.error?.code ?? "UPLOAD_FAILED"), {
      code: body?.error?.code ?? "UPLOAD_FAILED",
    });
  }
  return ((await response.json()) as { artifact: { id: string; kind: string } }).artifact;
}

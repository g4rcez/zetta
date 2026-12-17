import { serverOrigin } from "@/lib/server-origin";
import type { NoteAnchor } from "../reviews/anchors";

export type PublicNote = {
  id: string;
  versionId: string;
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

export type PublicReviewData = {
  id: string;
  title: string;
  kind: "video" | "image";
  status: "draft" | "in_review" | "changes_requested" | "approved";
  state: "shown" | "approved" | "changes_requested";
  currentVersionId: string | null;
  versions: { id: string; number: number; changeNote: string; createdAt: string }[];
  notes: PublicNote[];
};

export type PublicView = {
  portal: { name: string; role: "viewer" | "approver"; label: string };
  reviews: PublicReviewData[];
  tasks: { id: string; title: string; status: string }[];
};

/** Why a request on a link failed: the link does not work, too many requests, or something else. */
export class PortalFetchError extends Error {
  constructor(readonly kind: "not_found" | "too_many" | "other") {
    super(kind);
  }
}

/**
 * A request on a link. No cookie goes with it and none is needed: the link is the whole of who the person is. The server answers a link
 * that is wrong, old or closed with the same 404, so this does not tell them apart either.
 */
async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(
    new URL(`/api/portal/${encodeURIComponent(token)}${path}`, serverOrigin()),
    {
      ...init,
      credentials: "omit",
      headers: init?.body ? { "content-type": "application/json" } : {},
    },
  );
  if (response.status === 404) throw new PortalFetchError("not_found");
  if (response.status === 429) throw new PortalFetchError("too_many");
  if (!response.ok) throw new PortalFetchError("other");
  return (await response.json()) as T;
}

export const fetchView = (token: string) => request<PublicView>(token, "");

export const sendNote = (
  token: string,
  reviewId: string,
  body: { body: string; name: string; anchor: NoteAnchor; versionId: string },
) =>
  request<unknown>(token, `/reviews/${reviewId}/notes`, {
    method: "POST",
    body: JSON.stringify(body),
  });

export const sendDecision = (token: string, reviewId: string, decision: "approve" | "changes") =>
  request<unknown>(token, `/reviews/${reviewId}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });

export const mediaUrl = (token: string, reviewId: string, versionId: string) =>
  new URL(
    `/api/portal/${encodeURIComponent(token)}/reviews/${reviewId}/versions/${versionId}/content`,
    serverOrigin(),
  ).href;

const NAME_KEY = "zetta-portal-name";
/** The name the client gave once, kept in this browser so the next note does not ask again. */
export const rememberedName = () => {
  try {
    return window.localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
};
export const rememberName = (name: string) => {
  try {
    window.localStorage.setItem(NAME_KEY, name);
  } catch {
    // A browser that keeps nothing asks again next time.
  }
};

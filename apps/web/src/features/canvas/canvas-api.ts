import { queryOptions } from "@tanstack/react-query";
import type {
  CanvasRole,
  CanvasShareRole,
  CanvasSnapshot,
  CanvasVisibility,
  SendContext,
} from "@zetta/core/canvas";
import { PAGE_LIMIT_MAX, type Page } from "@zetta/core/page";

import { pageInfiniteOptions, withQuery } from "@/lib/page";
import { serverOrigin } from "@/lib/server-origin";
import { withWorkspace } from "@/lib/workspace-scope";
import { call } from "../chat/chat-client";
import type { CanvasScope } from "./canvas-filters";

/** A canvas as the list shows it. `role` is what the reader may do: the owner (or an administrator of a shared one) manages it. */
export type CanvasListItem = {
  id: string;
  title: string;
  visibility: CanvasVisibility;
  teamRole: CanvasShareRole;
  ownerUserId: string;
  ownerName: string;
  updatedAt: string;
  nodes: number;
  role: CanvasRole;
};
export type CanvasPerson = { userId: string; name: string; avatar?: unknown; title?: string };
export type CanvasSharing = {
  visibility: CanvasVisibility;
  teamRole: CanvasShareRole;
  version: number;
  people: Page<CanvasPerson & { role: CanvasShareRole }>;
};
export type CanvasAsset = { id: string; name: string; mimeType: string; size: number };

const KEY = ["canvases"] as const;

const toBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

export const canvasApi = {
  create: (title: string) =>
    call<{ id: string; title: string; version: number }>("/api/canvases", "POST", { title }),
  rename: (id: string, title: string, expectedVersion: number) =>
    call<{ id: string; title: string; version: number }>(`/api/canvases/${id}`, "PATCH", {
      title,
      expectedVersion,
    }),
  remove: (id: string) => call<{ ok: true }>(`/api/canvases/${id}`, "DELETE"),
  snapshot: (id: string) => call<CanvasSnapshot>(`/api/canvases/${id}`),
  sharing: (id: string) =>
    call<CanvasSharing>(withQuery(`/api/canvases/${id}/sharing`, { limit: PAGE_LIMIT_MAX })),
  setSharing: (
    id: string,
    input: {
      expectedVersion: number;
      visibility: CanvasVisibility;
      teamRole?: CanvasShareRole;
      people?: readonly { userId: string; role: CanvasShareRole }[];
    },
  ) =>
    call<{ visibility: CanvasVisibility; teamRole: CanvasShareRole; version: number }>(
      `/api/canvases/${id}/sharing`,
      "PUT",
      input,
    ),
  /** Puts a picture on the board. The node that shows it is the caller's to add. */
  uploadAsset: async (id: string, file: Blob, name: string) =>
    call<CanvasAsset>(`/api/canvases/${id}/assets`, "POST", {
      name,
      mimeType: file.type,
      dataBase64: await toBase64(file),
    }),
  /** Prepares the next message of a chat node: fresh attachments for what is wired into it (see `SendContext`). */
  sendContext: (id: string, chatNodeId: string, skip: readonly string[]) =>
    call<SendContext>(
      `/api/canvases/${id}/nodes/${chatNodeId}/send-context`,
      "POST",
      skip.length ? { skip } : {},
    ),
};

export const canvasQueries = {
  list: (filters: { scope: CanvasScope; q: string }) =>
    pageInfiniteOptions<CanvasListItem>([...KEY, "list", filters], "/api/canvases", {
      scope: filters.scope,
      q: filters.q,
    }),
  snapshot: (id: string) =>
    queryOptions({ queryKey: [...KEY, "snapshot", id], queryFn: () => canvasApi.snapshot(id) }),
  sharing: (id: string) =>
    queryOptions({ queryKey: [...KEY, "sharing", id], queryFn: () => canvasApi.sharing(id) }),
};

/** The picture of an asset, for an `<img>`: the browser sends the session cookie with it. */
export const assetUrl = (canvasId: string, assetId: string) =>
  withWorkspace(new URL(`/api/canvases/${canvasId}/assets/${assetId}/content`, serverOrigin()))
    .href;

/** The address of a board's socket. A socket cannot carry the workspace header, so it goes in the address. */
export function liveUrl(canvasId: string): string {
  const url = withWorkspace(new URL(`/api/canvases/${canvasId}/live`, serverOrigin()));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

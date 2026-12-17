import { queryOptions } from "@tanstack/react-query";

import { pageInfiniteOptions } from "@/lib/page";
import { call } from "../chat/chat-client";
import type { ReviewStatus } from "../reviews/reviews-api";

export type PortalStatus = "active" | "paused" | "revoked";
export type PortalRole = "viewer" | "approver";

/** One row of the list (apps/server/src/modules/portal/service.ts `list`). */
export type PortalRow = {
  id: string;
  name: string;
  status: PortalStatus;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  withClient: number;
  needsYou: number;
  approved: number;
  links: number;
};

export type PortalItem = {
  id: string;
  kind: "review" | "task";
  state: "shown" | "approved" | "changes_requested";
  reviewId: string | null;
  taskId: string | null;
  title: string;
  status: ReviewStatus | string;
  openNotes: number;
};

export type PortalLink = {
  id: string;
  label: string;
  role: PortalRole;
  expiresAt: string;
  revokedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
};

export type PortalDetail = {
  portal: Omit<PortalRow, "withClient" | "needsYou" | "approved" | "links">;
  items: PortalItem[];
  links: PortalLink[];
};

export type PortalsStatus = {
  enabled: boolean;
  reach: "public" | "private" | "loopback";
  origin: string;
};

/** A link just made: the token is in the address a client opens, and is never shown again. */
export type MadeLink = { access: PortalLink; token: string };

export const portalQueries = {
  list: () => pageInfiniteOptions<PortalRow>(["portals", "list"], "/api/portals"),
  one: (id: string) =>
    queryOptions({
      queryKey: ["portals", "one", id],
      queryFn: () => call<PortalDetail>(`/api/portals/${id}`),
    }),
  status: () =>
    queryOptions({
      queryKey: ["portals", "status"],
      queryFn: () => call<PortalsStatus>("/api/portals/status"),
    }),
};

export const createPortal = (name: string) =>
  call<{ portal: { id: string } }>("/api/portals", "POST", { name });
export const updatePortal = (id: string, body: { name?: string; status?: PortalStatus }) =>
  call<unknown>(`/api/portals/${id}`, "PATCH", body);
export const deletePortal = (id: string) => call<unknown>(`/api/portals/${id}`, "DELETE");
export const addItem = (id: string, refId: string) =>
  call<unknown>(`/api/portals/${id}/items`, "POST", { kind: "review", refId });
export const removeItem = (id: string, itemId: string) =>
  call<unknown>(`/api/portals/${id}/items/${itemId}`, "DELETE");
export const makeLink = (id: string, body: { label: string; role: PortalRole; days: number }) =>
  call<MadeLink>(`/api/portals/${id}/links`, "POST", body);
export const rotateLink = (id: string, linkId: string) =>
  call<MadeLink>(`/api/portals/${id}/links/${linkId}/rotate`, "POST");
export const revokeLink = (id: string, linkId: string) =>
  call<unknown>(`/api/portals/${id}/links/${linkId}`, "DELETE");

/** The address a client opens: this app, on the page that needs no account. */
export const linkUrl = (token: string, origin = window.location.origin) => `${origin}/p/${token}`;

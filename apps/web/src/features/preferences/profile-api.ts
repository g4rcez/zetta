import { queryOptions, useQuery } from "@tanstack/react-query";
import type { AvatarValue } from "@zetta/core/avatar";
import type { ProfileLines } from "@zetta/core/person-profile";
import type { SessionClient } from "@zetta/core/session-client";
import type { DeviceForm } from "@zetta/core/user-agent";

import { pageInfiniteOptions } from "@/lib/page";
import { STATIC } from "@/lib/query-policy";
import { call } from "../chat/chat-client";

export type Profile = { name: string; email: string; avatar: AvatarValue | null } & ProfileLines;
/** What `PATCH /api/profile` takes: only the fields that changed. */
export type ProfilePatch = { name?: string; avatar?: AvatarValue | null } & Partial<ProfileLines>;
export type ProfileSession = {
  id: string;
  /** `this` is the browser that asked. */
  device: "this" | "other";
  /** Which door it came through: a browser, the desktop app's window, or a phone paired by QR code. */
  client: SessionClient;
  userAgent: string | null;
  ipAddress: string | null;
  /** What the server read from the user-agent text: the browser and the system (null when it names none), and the kind of device. */
  browser: string | null;
  os: string | null;
  form: DeviceForm;
  createdAt: string;
  lastActiveAt: string | null;
  /** The live channel is open for it right now (always true for the browser asking). */
  online: boolean;
};

export const profileApi = {
  get: () => call<{ profile: Profile }>("/api/profile").then((r) => r.profile),
  update: (patch: ProfilePatch) =>
    call<{ profile: Profile }>("/api/profile", "PATCH", patch).then((r) => r.profile),
  /** Signs another device out. The session in use cannot be removed this way (409): that is signing out. */
  revokeSession: (id: string) =>
    call<{ ok: true }>(`/api/profile/sessions/${encodeURIComponent(id)}`, "DELETE"),
};

/** Both keys start with "profile": one invalidation refreshes the person and the session list. */
export const profileQueries = {
  me: () => queryOptions({ queryKey: ["profile"], queryFn: profileApi.get, ...STATIC }),
  /** This browser comes first, so the first page already says whether there are others. */
  sessions: () =>
    pageInfiniteOptions<ProfileSession>(["profile", "sessions"], "/api/profile/sessions"),
};

/** The signed-in person's name, email, picture and profile lines. Pass `enabled: false` while nobody is signed in. */
export const useProfile = (enabled = true) => useQuery({ ...profileQueries.me(), enabled });

import { queryOptions, useQuery } from "@tanstack/react-query";
import type { AvatarValue } from "@zetta/core/avatar";
import type { ProfileLines } from "@zetta/core/person-profile";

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
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
};

export const profileApi = {
  get: () => call<{ profile: Profile }>("/api/profile").then((r) => r.profile),
  update: (patch: ProfilePatch) =>
    call<{ profile: Profile }>("/api/profile", "PATCH", patch).then((r) => r.profile),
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

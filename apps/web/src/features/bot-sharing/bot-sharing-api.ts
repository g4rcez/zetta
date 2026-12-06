import { queryOptions } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX, type Page } from "@zetta/core/page";

import { pageInfiniteOptions, withQuery } from "@/lib/page";
import { call } from "../chat/chat-client";

/** Who sees a bot (docs/decisions/bot-sharing.md): the owner, the people on its list, or everyone in the workspace. */
export type SharingVisibility = "private" | "people" | "team";
export const SHARE_LIMIT = 100;

/** A person as the picker and the list show them: no e-mail address, a title when they have one. */
export type SharedPerson = { userId: string; name: string; avatar?: unknown; title?: string };
export type WorkspacePerson = SharedPerson & { isYou: boolean };
export type BotSharing = {
  visibility: SharingVisibility;
  version: number;
  people: Page<SharedPerson>;
};

const KEY = ["bot-sharing"] as const;

export const botSharingApi = {
  /** The visibility and the whole list (at most `SHARE_LIMIT` people, so one page holds it). */
  read: (botId: string) =>
    call<BotSharing>(withQuery(`/api/bots/${botId}/sharing`, { limit: PAGE_LIMIT_MAX })),
  set: (
    botId: string,
    expectedVersion: number,
    visibility: SharingVisibility,
    userIds?: readonly string[],
  ) =>
    call<{ visibility: SharingVisibility; version: number }>(`/api/bots/${botId}/sharing`, "PUT", {
      expectedVersion,
      visibility,
      ...(userIds ? { userIds } : {}),
    }),
};

export const botSharingQueries = {
  sharing: (botId: string) =>
    queryOptions({ queryKey: [...KEY, botId], queryFn: () => botSharingApi.read(botId) }),
  /** The people of the workspace a bot can be shared with, searched by name on the server. */
  people: (q = "") =>
    pageInfiniteOptions<WorkspacePerson>([...KEY, "people", q], "/api/workspace/people", { q }),
};

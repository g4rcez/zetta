import { queryOptions } from "@tanstack/react-query";

import { fetchAllPages } from "@/lib/page";
import { call } from "../chat/chat-client";

/**
 * Whose account at an app a bot uses when someone other than its owner talks to it. The owner chooses it per plugin:
 * `each_person` (whoever is talking uses the account they connected), `owner` (the owner's account, for everyone) or `team` (the
 * workspace's shared account).
 */
export type AccountUse = "owner" | "each_person" | "team";

export type BotAccountUse = {
  /** The plugin's id and name. */
  id: string;
  name: string;
  use: AccountUse;
  /** What the owner may pick now. */
  choices: AccountUse[];
  /** Mail, calendar, files or contacts: the owner's account holds private data. */
  personal: boolean;
  /** Whether the person reading may change it: the bot's owner, with more than one choice. */
  editable: boolean;
};

/** A kept answer to "may a bot someone else owns use my own account?": for one bot, or for every such bot. */
export type AccountConsent = {
  id: string;
  reach: "bot" | "all";
  botId: string | null;
  botName: string | null;
  createdAt: string;
};

export const accountUseApi = {
  list: (botId: string) => fetchAllPages<BotAccountUse>(`/api/bots/${botId}/account-use`),
  set: (botId: string, plugin: string, use: AccountUse) =>
    call<{ id: string; use: AccountUse }>(`/api/bots/${botId}/account-use/${plugin}`, "PUT", {
      use,
    }),
  consents: () => fetchAllPages<AccountConsent>("/api/account-consents"),
  forget: (id: string) => call(`/api/account-consents/${id}`, "DELETE"),
};

export const accountUseQueries = {
  // Under "plugins": switching a plugin on or off for the bot refreshes it with the rest.
  bot: (botId: string) =>
    queryOptions({
      queryKey: ["plugins", "account-use", botId],
      queryFn: () => accountUseApi.list(botId),
    }),
  consents: () =>
    queryOptions({ queryKey: ["account-consents"], queryFn: () => accountUseApi.consents() }),
};

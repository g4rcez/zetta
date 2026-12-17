import { queryOptions } from "@tanstack/react-query";
import type {
  AccountEngine,
  AccountKind,
  AccountRuntime,
  AccountState,
  AccountUse,
  ServerLogin,
  SharedAccount,
  SignInMethod,
  AccountScope,
} from "@zetta/core/engine-accounts";
import type { AccountLimits } from "@zetta/core/account-limits";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import { callPage, fetchAllPages } from "@/lib/page";
import { queryClient } from "@/lib/query-client";
import { call, sendSealed } from "../chat/chat-client";

/** One of the person's agent accounts as the server answers: never a secret. */
export type EngineAccount = {
  id: string;
  engine: AccountEngine;
  kind: AccountKind;
  provider: string | null;
  label: string;
  use: AccountUse;
  state: AccountState;
  checkedAt: string | null;
  createdAt: string;
};
export type EngineAccountsList = {
  accounts: EngineAccount[];
  /** False when this server cannot store a secret yet: only a CLI's own sign-in can be an account. */
  sealed: boolean;
  serverLogin: ServerLogin;
  /** `needs_container`: bots cannot run on a person's account on this server, so none can be connected. */
  runtime: AccountRuntime;
  /** The accounts an administrator connected for the whole workspace: whoever has none of their own runs on them. */
  workspace: EngineAccount[];
  /** An owner or an administrator may connect one for the workspace. */
  mayConnectForWorkspace: boolean;
  methods: Record<AccountEngine, readonly SignInMethod[]>;
};
/** A guided sign-in while it runs. */
export type SignIn = {
  id: string;
  engine: AccountEngine;
  method: string;
  state: "starting" | "waiting" | "done" | "failed" | "cancelled";
  url: string | null;
  code: string | null;
  input: "code" | "none";
  message: string | null;
  accountId: string | null;
};
/** One bot's configuration, and the account this person chose to pay for it. No account means their default one. */
export type BotEngineChoice = {
  botId: string;
  owner: boolean;
  /** The bot runs on its owner's account for this person in every chat: nothing here is theirs to choose. */
  ownerPays: boolean;
  /** The bot's own engine, model and thinking level: its owner's to set, and what everyone runs. */
  default: { harness: string; model: string | null; effort: string | null };
  accountId: string | null;
  sharedAccount: SharedAccount;
};
/** For an administrator: one account of a person of the workspace, with nothing that names or opens it. */
export type PersonAccount = {
  userId: string;
  id: string;
  engine: AccountEngine;
  kind: AccountKind;
  state: AccountState;
  use: AccountUse;
};

/** One account beside what it may still use, as the limits view lists it. */
export type AccountWithLimits = {
  account: EngineAccount;
  limits: AccountLimits;
  /** The account hit a limit and rests until then (ISO time); null when it does not. */
  restingUntil: string | null;
};
/** The accounts a bot falls back on when its own hits a limit, in the order they are tried. */
export type BotFallbacks = {
  botId: string;
  max: number;
  accounts: (EngineAccount & { restingUntil: string | null })[];
};
/** Bots of one engine that run on no account the server can read, and why. */
export type UncoveredEngine = {
  engine: AccountEngine;
  reason: "server_login" | "no_account";
  bots: string[];
};
export type LimitsList = { items: AccountWithLimits[]; uncovered: UncoveredEngine[] };

const KEY = ["engine-accounts"] as const;
const refresh = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: KEY }),
    // The status of each engine reads better once an account is there.
    queryClient.invalidateQueries({ queryKey: ["harnesses"] }),
  ]);
const base = "/api/engine-accounts";

/**
 * Every account of the person, with what the list answers beside them. A person has a few and every screen picks among them by engine,
 * so the whole set is read.
 */
async function listAccounts(): Promise<EngineAccountsList> {
  const { items, nextCursor, ...rest } = await callPage<
    EngineAccount,
    Omit<EngineAccountsList, "accounts">
  >(`${base}/`, { limit: PAGE_LIMIT_MAX });
  const accounts = nextCursor ? await fetchAllPages<EngineAccount>(`${base}/`) : items;
  return { ...rest, accounts };
}

export const engineAccountsApi = {
  list: listAccounts,
  /** Every account the person may see the limits of, each read from its vendor (or from the last reading, if it is under two minutes old). */
  limits: async (): Promise<LimitsList> => {
    let uncovered: UncoveredEngine[] = [];
    const items = await fetchAllPages<AccountWithLimits, { uncovered: UncoveredEngine[] }>(
      `${base}/limits`,
      {},
      (page) => void (uncovered = page.uncovered),
    );
    return { items, uncovered };
  },
  /** Reads every account from its vendor again, then the list is read again. */
  refreshLimits: () =>
    call(`${base}/limits/refresh`, "POST").then(() =>
      queryClient.invalidateQueries({ queryKey: [...KEY, "limits"] }),
    ),
  /** The token or key is sealed in the browser for this person and this engine; the request never carries it in the open. */
  paste: (input: {
    engine: AccountEngine;
    method: string;
    provider?: string;
    label?: string;
    secret: string;
    for?: AccountScope;
  }) =>
    sendSealed(`engine-account.create:${input.engine}`, { secret: input.secret }, (sealed) =>
      call<{ account: EngineAccount }>(`${base}/`, "POST", {
        engine: input.engine,
        method: input.method,
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.label ? { label: input.label } : {}),
        ...(input.for === "workspace" ? { for: "workspace" } : {}),
        sealed,
      }),
    ).then(async (r) => {
      await refresh();
      return r.account;
    }),
  startSignIn: (engine: AccountEngine, method: string, scope: AccountScope = "mine") =>
    call<{ signIn: SignIn }>(`${base}/sign-in`, "POST", {
      engine,
      method,
      ...(scope === "workspace" ? { for: "workspace" } : {}),
    }).then((r) => r.signIn),
  /** An owner or an administrator picks the workspace account in use. */
  setWorkspaceDefault: (id: string) => call(`${base}/workspace/${id}/default`, "PUT").then(refresh),
  /** An owner or an administrator disconnects an account of the workspace. */
  removeForWorkspace: (id: string) => call(`${base}/workspace/${id}`, "DELETE").then(refresh),
  signIn: (id: string) => call<{ signIn: SignIn }>(`${base}/sign-in/${id}`).then((r) => r.signIn),
  sendCode: (id: string, text: string) =>
    call<{ signIn: SignIn }>(`${base}/sign-in/${id}/input`, "POST", { text }).then((r) => r.signIn),
  cancelSignIn: (id: string) => call(`${base}/sign-in/${id}`, "DELETE"),
  setDefault: (id: string) => call(`${base}/${id}/default`, "PUT").then(refresh),
  /** Asks again whether a signed-out account works: its CLI for a sign-in, the next run for a token or a key. */
  check: (id: string) =>
    call<{ account?: EngineAccount }>(`${base}/${id}/check`, "POST").then(async (r) => {
      await refresh();
      return r.account;
    }),
  remove: (id: string) => call(`${base}/${id}`, "DELETE").then(refresh),
  refresh,
  choice: (botId: string) =>
    call<{ choice: BotEngineChoice }>(`${base}/bots/${botId}`).then((r) => r.choice),
  saveChoice: (botId: string, choice: { accountId: string | null }) =>
    call<{ choice: BotEngineChoice }>(`${base}/bots/${botId}`, "PUT", choice).then(async (r) => {
      await queryClient.invalidateQueries({ queryKey: [...KEY, "bot", botId] });
      return r.choice;
    }),
  fallbacks: (botId: string) => call<BotFallbacks>(`${base}/bots/${botId}/fallbacks`),
  saveFallbacks: (botId: string, accountIds: string[]) =>
    call<BotFallbacks>(`${base}/bots/${botId}/fallbacks`, "PUT", { accountIds }).then(async (r) => {
      await queryClient.invalidateQueries({ queryKey: [...KEY, "bot", botId] });
      return r;
    }),
  saveShared: (botId: string, sharedAccount: SharedAccount) =>
    call(`${base}/bots/${botId}/shared`, "PUT", { sharedAccount }).then(() =>
      queryClient.invalidateQueries({ queryKey: [...KEY, "bot", botId] }),
    ),
  /** Every account of every person: the people list shows each person's beside them, whichever page they are on. */
  people: () => fetchAllPages<PersonAccount>(`${base}/people`),
  removeFor: (userId: string, id: string) =>
    call(`${base}/people/${encodeURIComponent(userId)}/${id}`, "DELETE").then(() =>
      queryClient.invalidateQueries({ queryKey: [...KEY, "people"] }),
    ),
};

export const engineAccountsQueries = {
  limits: () =>
    queryOptions({
      queryKey: [...KEY, "limits"],
      queryFn: () => engineAccountsApi.limits(),
      // The server keeps a reading for two minutes: asking again sooner would only hand back the same one.
      staleTime: 60_000,
    }),
  list: () => queryOptions({ queryKey: [...KEY, "mine"], queryFn: () => engineAccountsApi.list() }),
  choice: (botId: string) =>
    queryOptions({
      queryKey: [...KEY, "bot", botId],
      queryFn: () => engineAccountsApi.choice(botId),
    }),
  fallbacks: (botId: string) =>
    queryOptions({
      queryKey: [...KEY, "bot", botId, "fallbacks"],
      queryFn: () => engineAccountsApi.fallbacks(botId),
    }),
  people: () =>
    queryOptions({ queryKey: [...KEY, "people"], queryFn: () => engineAccountsApi.people() }),
};

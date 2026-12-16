import { queryOptions } from "@tanstack/react-query";
import type {
  RuleCondition,
  RuleDecision,
  RuleEffect,
  RuleFact,
  RuleState,
} from "@zetta/core/workspace-rules";

import { callPage, fetchAllPages } from "@/lib/page";
import { queryClient } from "@/lib/query-client";
import { call } from "../chat/chat-client";
import type { WorkspacePerson } from "../bot-sharing/bot-sharing-api";

/** A rule as `GET /api/workspace-rules` answers (apps/server/src/modules/workspace-rules/store.ts). `condition` is null when it no longer reads. */
export type WorkspaceRuleRow = {
  id: string;
  effect: RuleEffect;
  description: string;
  condition: RuleCondition | null;
  state: RuleState;
  createdAt: string;
  updatedAt: string;
};
export type RuleBody = {
  effect: RuleEffect;
  description: string;
  condition: RuleCondition;
  state: RuleState;
};
export type WhatIfBody = {
  facts: Partial<Record<RuleFact, string | string[]>>;
  unknown: RuleFact[];
  draft?: RuleBody;
  draftId?: string;
};

/** Why bot runs cannot ask the server about a rule (apps/server/src/modules/server-reach.ts), or null when they can. */
export type ReachProblem = "no_network" | "isolated_network";

const KEY = ["workspace-rules"] as const;
const refresh = () => queryClient.invalidateQueries({ queryKey: KEY });

export const rulesApi = {
  /** The page lists every rule: a workspace keeps few, and their order is the order they were written. */
  list: () => fetchAllPages<WorkspaceRuleRow>("/api/workspace-rules"),
  reach: () => call<{ problem: ReachProblem | null }>("/api/workspace-rules/reach"),
  create: (body: RuleBody) =>
    call<WorkspaceRuleRow>("/api/workspace-rules", "POST", body).then(
      async (r) => (await refresh(), r),
    ),
  update: (id: string, body: RuleBody) =>
    call<WorkspaceRuleRow>(`/api/workspace-rules/${id}`, "PUT", body).then(
      async (r) => (await refresh(), r),
    ),
  setState: (id: string, state: RuleState) =>
    call<WorkspaceRuleRow>(`/api/workspace-rules/${id}/state`, "POST", { state }).then(refresh),
  remove: (id: string) =>
    call<{ id: string }>(`/api/workspace-rules/${id}`, "DELETE").then(refresh),
  whatIf: (body: WhatIfBody) => call<RuleDecision>("/api/workspace-rules/what-if", "POST", body),
  /** The first page of the workspace's people, for the person fact. */
  people: () =>
    callPage<WorkspacePerson>("/api/workspace/people", { limit: 100 }).then((p) => p.items),
};

export const rulesQueries = {
  list: () => queryOptions({ queryKey: KEY, queryFn: () => rulesApi.list() }),
  people: () => queryOptions({ queryKey: [...KEY, "people"], queryFn: () => rulesApi.people() }),
  reach: () => queryOptions({ queryKey: [...KEY, "reach"], queryFn: () => rulesApi.reach() }),
};

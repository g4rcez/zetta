import { queryOptions } from "@tanstack/react-query";

import { serverOrigin } from "@/lib/server-origin";
import { call } from "../chat/chat-client";
import type { UsageBars, UsageGroup, UsagePeriod, UsageScope, UsageView } from "./usage-search";

/** What GET /api/usage sends (apps/server/src/modules/usage/service.ts). */
export type UsageTokens = {
  runs: number;
  /** Runs whose engine reported tokens. */
  reportedRuns: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  /** What the runs cost in US dollars, as the engine reported it; on a subscription account it is notional. */
  costUsd: number;
  /** Runs whose engine reported a cost. */
  costedRuns: number;
};
export type UsageRow = UsageTokens & {
  /** The bot or the person; null for runs with no bot, and for a model row. */
  id: string | null;
  name: string | null;
  /** Model rows: the engine that ran, `learning` or `unknown`. */
  engine: string | null;
  /** Model rows: the model the bot is set to for that engine now. */
  model: string | null;
};
export type UsageReport = {
  period: UsagePeriod;
  bucket: UsageBars;
  scope: UsageScope;
  group: UsageGroup;
  from: string;
  to: string;
  totals: UsageTokens;
  /** One value per bar; `buckets` are the first day of each (YYYY-MM-DD, UTC), oldest first. */
  series: {
    buckets: string[];
    input: number[];
    output: number[];
    cacheRead: number[];
    cacheWrite: number[];
  };
  rows: UsageRow[];
  /** `top`: only the biggest rows are here. */
  listed: "all" | "top";
};

/** The filters as the server reads them; the page and the file ask with the same ones. */
const queryOf = (view: UsageView) =>
  new URLSearchParams({
    period: view.period,
    bucket: view.bars,
    scope: view.scope,
    group: view.group,
  }).toString();

export const usageQueries = {
  report: (view: UsageView) =>
    queryOptions({
      queryKey: ["usage", view.period, view.bars, view.scope, view.group],
      queryFn: async () =>
        (await call<{ usage: UsageReport }>(`/api/usage?${queryOf(view)}`)).usage,
    }),
};

/** The same rows as a CSV file: the server answers with an attachment. */
export const exportUrl = (view: UsageView) =>
  new URL(`/api/usage/export.csv?${queryOf(view)}`, serverOrigin()).href;

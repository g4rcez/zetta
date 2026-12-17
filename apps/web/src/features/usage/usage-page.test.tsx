import { expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { createSettle } from "@/test-support/settle";
import { setupDom } from "../skills/dom-env";
import type { UsageReport, UsageRow } from "./usage-api";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const BOT = "00000000-0000-7000-8000-000000000001";
const OTHER = "00000000-0000-7000-8000-000000000002";
const row = (over: Partial<UsageRow>): UsageRow => ({
  id: null,
  name: null,
  engine: null,
  model: null,
  runs: 3,
  reportedRuns: 3,
  costUsd: 0.5,
  costedRuns: 2,
  input: 1200,
  output: 340,
  cacheRead: 56_000,
  cacheWrite: 7800,
  total: 65_340,
  ...over,
});
const ROWS = {
  bot: [
    row({ id: BOT, name: "Da Vinci" }),
    row({
      id: OTHER,
      name: "Quiet",
      runs: 2,
      reportedRuns: 0,
      costUsd: 0,
      costedRuns: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    }),
  ],
  model: [
    row({ engine: "codex", model: "model-main" }),
    row({ engine: "codex", model: null, runs: 1 }),
    row({ engine: "learning", runs: 1 }),
  ],
  person: [row({ id: "u1", name: "Ana Souza" }), row({ id: "u2", name: null })],
} as const;

function reportFor(params: URLSearchParams): UsageReport {
  const group = (params.get("group") ?? "bot") as keyof typeof ROWS;
  const bucket = (params.get("bucket") ?? "day") as UsageReport["bucket"];
  const buckets =
    bucket === "month"
      ? ["2026-10-01", "2026-11-01", "2026-12-01"]
      : ["2026-12-12", "2026-12-13", "2026-12-14"];
  return {
    period: (params.get("period") ?? "30d") as UsageReport["period"],
    bucket,
    scope: (params.get("scope") ?? "mine") as UsageReport["scope"],
    group,
    from: "2026-11-15T00:00:00.000Z",
    to: "2026-12-14T12:00:00.000Z",
    totals: {
      runs: 5,
      reportedRuns: 3,
      costUsd: 0.5,
      costedRuns: 2,
      input: 1200,
      output: 340,
      cacheRead: 56_000,
      cacheWrite: 7800,
      total: 65_340,
    },
    series: {
      buckets,
      input: [200, 0, 1000],
      output: [40, 0, 300],
      cacheRead: [6000, 0, 50_000],
      cacheWrite: [800, 0, 7000],
    },
    rows: [...ROWS[group]],
    listed: "all",
  };
}

const asked: string[] = [];
let answer: "ok" | "empty" | "forbidden" = "ok";
const fake = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const bots = answerBots(url, [{ id: BOT, name: "Da Vinci", kind: "specialist" }], {
    method: init?.method,
  });
  if (bots) return bots;
  asked.push(`${url.pathname}${url.search}`);
  if (url.pathname === "/api/usage") {
    if (answer === "forbidden")
      return Response.json(
        {
          error: { code: "FORBIDDEN", message: "Only an administrator can see everyone's usage." },
        },
        { status: 403 },
      );
    const usage = reportFor(url.searchParams);
    if (answer === "empty")
      return Response.json({
        usage: {
          ...usage,
          rows: [],
          totals: {
            runs: 0,
            reportedRuns: 0,
            costUsd: 0,
            costedRuns: 0,
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            total: 0,
          },
          series: {
            ...usage.series,
            input: [0, 0, 0],
            output: [0, 0, 0],
            cacheRead: [0, 0, 0],
            cacheWrite: [0, 0, 0],
          },
        },
      });
    return Response.json({ usage });
  }
  return Response.json(
    { error: { code: "TEST", message: `unexpected ${url.pathname}` } },
    { status: 404 },
  );
}) as typeof fetch;

const text = () => win.document.body.textContent ?? "";
const { track, settle } = createSettle(act, text);
globalThis.fetch = track(fake);

/** The page on its route, opened at `entry`: the address is the only input, and nothing is clicked. */
async function mount(entry: string, isAdmin = false) {
  asked.length = 0;
  const {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    Outlet,
    RouterProvider,
  } = await import("@tanstack/react-router");
  const { UsagePage } = await import("./usage-page");
  const { parseUsageSearch } = await import("./usage-search");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <Outlet />
      </QueryClientProvider>
    ),
  });
  const usage = createRoute({
    getParentRoute: () => root,
    path: "/usage",
    validateSearch: (s: Record<string, unknown>) => parseUsageSearch(s),
    component: function UsageRoute() {
      return <UsagePage isAdmin={isAdmin} search={usage.useSearch()} />;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([usage]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () =>
    createRoot(host as unknown as Element).render(<RouterProvider router={router} />),
  );
  await settle();
  return { host, router };
}
const current = (host: Element) =>
  [...host.querySelectorAll("a[aria-current=page]")].map((a) => a.textContent);
const cells = (host: Element) =>
  [...host.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.children].map((c) => c.textContent ?? ""),
  );

test("the plain address shows my usage of the last 30 days: the totals, the bars and the table by bot", async () => {
  answer = "ok";
  const { host } = await mount("/usage");
  expect(asked).toEqual(["/api/usage?period=30d&bucket=day&scope=mine&group=bot"]);
  expect(text()).toContain("How many tokens your bots used.");
  // The figures, in full.
  const tiles = [...host.querySelectorAll("dl dt")].map((dt) => [
    dt.textContent,
    dt.nextElementSibling?.firstElementChild?.textContent,
  ]);
  expect(tiles).toEqual([
    ["Total tokens", "65,340"],
    ["Input", "1,200"],
    ["Output", "340"],
    ["Cache read", "56,000"],
    ["Cache write", "7,800"],
    // Only the runs that reported a cost add one.
    ["Cost", "$0.50"],
  ]);
  expect(text()).toContain("5 runs");
  expect(text()).toContain("2 runs reported a cost");
  expect(text()).toContain("Tokens come from 3 of 5 runs: some engines do not report them.");
  // One chart, stacked, described by the totals of each kind of token.
  const chart = host.querySelector("svg[role=img]");
  expect(chart?.getAttribute("aria-label")).toBe(
    "Tokens per day. Total: Input 1,200, Output 340, Cache read 56,000, Cache write 7,800.",
  );
  // Two days with tokens, four kinds each.
  const bars = [...(chart?.querySelectorAll("path") ?? [])];
  expect(bars).toHaveLength(8);
  for (const d of bars) expect(d.getAttribute("d") ?? "").not.toContain("NaN");
  expect(chart?.textContent).toContain("Dec 14");
  // The table by bot; a bot whose engine reports nothing shows its runs and no made-up zero.
  expect(text()).toContain("By bot");
  expect(cells(host)).toEqual([
    ["Da Vinci", "3", "1,200", "340", "56,000", "7,800", "65,340", "$0.50"],
    ["Quiet", "2", "–", "–", "–", "–", "–", "–"],
  ]);
  expect(current(host)).toEqual(["30 days", "Day", "Bot"]);
  // Not an admin: no choice of whose usage, and no grouping by person.
  expect(text()).not.toContain("Everyone");
  expect(text()).not.toContain("Person");
});

test("the export link asks the server for the same view as a file", async () => {
  answer = "ok";
  const { host } = await mount("/usage?period=7d&group=model");
  const link = [...host.querySelectorAll("a")].find((a) => a.textContent === "Export CSV")!;
  expect(link.getAttribute("href")).toBe(
    "http://api.test/api/usage/export.csv?period=7d&bucket=day&scope=mine&group=model",
  );
  expect(link.hasAttribute("download")).toBe(true);
});

test("the address chooses the period, the bars and the grouping by model", async () => {
  answer = "ok";
  const { host } = await mount("/usage?period=12m&group=model");
  expect(asked).toEqual(["/api/usage?period=12m&bucket=month&scope=mine&group=model"]);
  expect(current(host)).toEqual(["12 months", "Month", "Model"]);
  expect(text()).toContain("Tokens per month");
  expect(text()).toContain("By model");
  expect(cells(host).map((r) => r[0])).toEqual([
    "Codex · model-main",
    "Codex · default model",
    "Background learning",
  ]);
  expect(text()).toContain("The model shown is the one the bot is set to now.");
  expect(host.querySelector("svg[role=img]")?.textContent).toContain("Dec 26");
});

test("an admin with scope=all sees everyone, grouped by person", async () => {
  answer = "ok";
  const { host } = await mount("/usage?scope=all&group=person&period=90d", true);
  expect(asked).toEqual(["/api/usage?period=90d&bucket=week&scope=all&group=person"]);
  expect(current(host)).toEqual(["Everyone", "90 days", "Week", "Person"]);
  expect(text()).toContain("everyone in this workspace");
  expect(cells(host).map((r) => r[0])).toEqual(["Ana Souza", "Removed person"]);
  const link = [...host.querySelectorAll("a")].find((a) => a.textContent === "Export CSV")!;
  expect(link.getAttribute("href")).toContain("scope=all&group=person");
});

test("a person who is not an admin opening an everyone link gets their own usage and never asks for the rest", async () => {
  answer = "ok";
  const { host } = await mount("/usage?scope=all&group=person");
  expect(asked).toEqual(["/api/usage?period=30d&bucket=day&scope=mine&group=bot"]);
  expect(current(host)).toEqual(["30 days", "Day", "Bot"]);
});

test("every filter is a link to its own address", async () => {
  answer = "ok";
  const { host } = await mount("/usage?period=90d&bars=day", true);
  const href = (label: string) =>
    [...host.querySelectorAll("nav a")].find((a) => a.textContent === label)?.getAttribute("href");
  expect(href("Everyone")).toBe("/usage?period=90d&bars=day&scope=all");
  // A new period goes back to its own bars.
  expect(href("12 months")).toBe("/usage?period=12m");
  expect(href("30 days")).toBe("/usage");
  expect(href("Week")).toBe("/usage?period=90d");
  expect(href("Model")).toBe("/usage?period=90d&bars=day&group=model");
});

test("a period with no run says so instead of drawing an empty chart and table", async () => {
  answer = "empty";
  const { host } = await mount("/usage?period=7d");
  expect(text()).toContain("Nothing in this range.");
  expect(text()).toContain("No bot ran in this period.");
  expect(host.querySelector("svg[role=img]")).toBeNull();
  expect(host.querySelector("table")).toBeNull();
});

test("a refusal from the server is shown as its message", async () => {
  answer = "forbidden";
  await mount("/usage");
  expect(text()).toContain("Only an administrator can see everyone's usage.");
});

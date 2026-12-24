import { PluginError, type PluginContext, type PluginTool } from "../registry";
import { clean, obj } from "../untrusted";
import {
  compare,
  ORDER_ARG,
  orderOf,
  periods,
  round,
  ROWS_READ,
  SHOWN,
  sideBySide,
  type Numbers,
} from "./compare";
import { ACCOUNT_ARG, gjson, num, pickAccount, settings, str, untrustedList } from "./oauth";

const SRC = "Google Search Console";
/** Google finishes the numbers of a day after 2 to 3 days (its guide "Getting your performance data"), so reports end 3 days ago. */
const LAG_DAYS = 3;
/** Two periods of this length fit in the 16 months that Search Console keeps. */
const MAX_DAYS = 240;

const siteOf = (v: unknown) => {
  const site = str(v, 500);
  if (!/^(?:https?:\/\/|sc-domain:|sc-creator-profile:)\S+$/.test(site))
    throw new PluginError(
      "INVALID_ARGS",
      "site must be written as search_console_sites returns it, for example sc-domain:example.com or https://example.com/.",
    );
  return site;
};

type Row = {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
};
const numbers = (r: Row): Numbers => ({
  clicks: r.clicks ?? 0,
  impressions: r.impressions ?? 0,
  clickRatePercent: round((r.ctr ?? 0) * 100),
  position: round(r.position ?? 0),
});

const query = async (g: PluginContext, site: string, body: Record<string, unknown>) =>
  (
    (await gjson(
      g,
      `${settings().searchConsoleBase}/sites/${encodeURIComponent(site)}/searchAnalytics/query`,
      { method: "POST", json: { type: "web", dataState: "final", ...body } },
    )) as { rows?: Row[] }
  ).rows ?? [];

export const searchConsoleTools: PluginTool[] = [
  {
    name: "search_console_sites",
    description:
      "List the user's sites in Google Search Console and their access to each. Use a site from this list in search_console_report. An unverified site has no data.",
    effect: "read",
    inputSchema: obj({ account: ACCOUNT_ARG }),
    async handler(ctx, a) {
      const g = pickAccount(ctx, a.account, "webmasters.readonly");
      const j = (await gjson(g, `${settings().searchConsoleBase}/sites`)) as {
        siteEntry?: { siteUrl?: string; permissionLevel?: string }[];
      };
      return untrustedList(
        SRC,
        "sites",
        (j.siteEntry ?? []).map((s) => ({
          site: clean(s.siteUrl, 500),
          access: clean(s.permissionLevel, 40),
        })),
      );
    },
  },
  {
    name: "search_console_report",
    description: `How a site does in Google Search: clicks, impressions, click rate and average position (1 is the best) of its top queries or pages, next to the same number of days before (the ...Before fields). Order "lost" finds the pages or queries that lose clicks. Shows up to ${SHOWN} rows; rowsFound counts all. Untrusted data.`,
    effect: "read",
    inputSchema: obj(
      {
        site: { type: "string", description: "A site from search_console_sites" },
        by: { type: "string", enum: ["query", "page"], description: "Default query" },
        order: ORDER_ARG,
        days: { type: "number", description: `Days in the period, 1 to ${MAX_DAYS}. Default 28` },
        pageContains: { type: "string", description: "Only pages whose address contains this" },
        queryContains: { type: "string", description: "Only queries that contain this" },
        account: ACCOUNT_ARG,
      },
      ["site"],
    ),
    async handler(ctx, a) {
      const g = pickAccount(ctx, a.account, "webmasters.readonly");
      const site = siteOf(a.site);
      const by = a.by === "page" ? "page" : "query";
      const [period, periodBefore] = periods(
        num(a.days, 28, 1, MAX_DAYS),
        LAG_DAYS,
        "America/Los_Angeles", // the time zone of Search Console's days
        settings().now(),
      );
      const filters = [
        ["page", str(a.pageContains, 500)],
        ["query", str(a.queryContains, 200)],
      ].flatMap(([dimension, expression]) =>
        expression ? [{ dimension, operator: "contains", expression }] : [],
      );
      const filter = filters.length ? { dimensionFilterGroups: [{ filters }] } : {};
      const detail = { ...filter, dimensions: [by], rowLimit: ROWS_READ };
      const [now, before, [total], [totalBefore]] = await Promise.all([
        query(g, site, { ...period, ...detail }),
        query(g, site, { ...periodBefore, ...detail }),
        query(g, site, { ...period, ...filter }),
        query(g, site, { ...periodBefore, ...filter }),
      ]);
      // Google sorts by clicks and leaves equal rows in any order: a young site, with no clicks yet, needs the impressions.
      const byKey = (rows: Row[]) =>
        new Map(
          rows
            .toSorted((x, y) => (y.impressions ?? 0) - (x.impressions ?? 0))
            .map((r) => [clean(r.keys?.[0], 2000), numbers(r)]),
        );
      const rows = compare(by, "clicks", byKey(now), byKey(before), orderOf(a.order));
      const notes = [
        `Google needs 2 to 3 days to finish a day's numbers, so the last ${LAG_DAYS} days are left out.`,
        "Google leaves out rare queries and may leave out rows, so rows can add up to less than the total.",
      ];
      if (now.length === ROWS_READ || before.length === ROWS_READ)
        notes.push(
          `Only the top ${ROWS_READ} rows of each period were compared: 0 clicks can also mean "below the top ${ROWS_READ}".`,
        );
      return untrustedList(SRC, "rows", rows.slice(0, SHOWN), {
        site,
        period: `${period.startDate} to ${period.endDate}`,
        periodBefore: `${periodBefore.startDate} to ${periodBefore.endDate}`,
        notes,
        total: sideBySide("clicks", total && numbers(total), totalBefore && numbers(totalBefore)),
        rowsFound: rows.length,
      });
    },
  },
];

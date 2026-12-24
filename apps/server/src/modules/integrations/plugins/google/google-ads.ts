import { PluginError, type PluginContext, type PluginTool } from "../registry";
import { clean, obj } from "../untrusted";
import { compare, periods, round, ROWS_READ, SHOWN, sideBySide, type Numbers } from "./compare";
import { ACCOUNT_ARG, clip, gjson, num, pickAccount, settings, str, untrustedList } from "./oauth";

/**
 * Google Ads, reading only. Google has no read-only permission for it (the one scope, `adwords`, also allows changes), so this file is
 * what keeps the promise: it calls `customers:listAccessibleCustomers` and `googleAds:search`, which cannot change anything, and never
 * a `:mutate` method. The person's text never becomes part of a query.
 */
const SRC = "Google Ads";
const MAX_DAYS = 365;
/** Accounts looked into by google_ads_accounts, one or two requests each. */
const MAX_ACCOUNTS = 20;

const REPORTS = {
  overview: undefined,
  campaigns: { from: "campaign", select: "campaign.name", label: "campaign" },
  keywords: {
    from: "keyword_view",
    select: "ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type",
    label: "keyword",
  },
  // Not search_term_view: that one leaves out Performance Max.
  search_terms: {
    from: "campaign_search_term_view",
    select: "campaign_search_term_view.search_term",
    label: "searchTerm",
  },
} as const;
const REPORT_NAMES = Object.keys(REPORTS) as (keyof typeof REPORTS)[];
const ORDERS = ["cost", "wasted", "lost", "gained"] as const;

type Metrics = {
  costMicros?: string;
  clicks?: string;
  impressions?: string;
  conversions?: number;
  conversionsValue?: number;
};
type Row = {
  metrics?: Metrics;
  campaign?: { name?: string };
  adGroupCriterion?: { keyword?: { text?: string; matchType?: string } };
  campaignSearchTermView?: { searchTerm?: string };
  customer?: {
    id?: string;
    descriptiveName?: string;
    currencyCode?: string;
    timeZone?: string;
    manager?: boolean;
  };
  customerClient?: { id?: string; descriptiveName?: string; currencyCode?: string };
};
const METRICS =
  "metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions, metrics.conversions_value";

const customerId = (v: unknown, name: string) => {
  const id = str(v, 20).replaceAll("-", "");
  if (!/^\d{1,12}$/.test(id))
    throw new PluginError(
      "INVALID_ARGS",
      `${name} must be the number that google_ads_accounts returns, for example 123-456-7890.`,
    );
  return id;
};

/** One read. `manager` is the manager account through which the person reaches `customer`. */
async function search(g: PluginContext, customer: string, query: string, manager?: string) {
  const j = (await gjson(g, `${settings().adsBase}/customers/${customer}/googleAds:search`, {
    method: "POST",
    json: { query },
    ...(manager && { headers: { "login-customer-id": manager } }),
  })) as { results?: Row[] };
  return j.results ?? [];
}

const money = (n: number) => Math.round(n * 100) / 100;
/** The rows added up by key (one keyword can be in many ad groups), and only then the rates. */
function byKey(rows: Row[], keyOf: (r: Row) => string) {
  const sums = new Map<string, Required<Record<keyof Metrics, number>>>();
  for (const r of rows) {
    const key = keyOf(r);
    const s = sums.get(key) ?? {
      costMicros: 0,
      clicks: 0,
      impressions: 0,
      conversions: 0,
      conversionsValue: 0,
    };
    for (const k of Object.keys(s) as (keyof Metrics)[]) s[k] += Number(r.metrics?.[k] ?? 0);
    sums.set(key, s);
  }
  return new Map(
    [...sums].map(([key, s]): [string, Numbers] => {
      const cost = s.costMicros / 1e6;
      return [
        key,
        {
          cost: money(cost),
          clicks: s.clicks,
          impressions: s.impressions,
          ...(s.impressions && { clickRatePercent: round((s.clicks / s.impressions) * 100) }),
          ...(s.clicks && { costPerClick: money(cost / s.clicks) }),
          conversions: money(s.conversions),
          ...(s.conversions && { costPerConversion: money(cost / s.conversions) }),
          ...(s.conversionsValue && { conversionValue: money(s.conversionsValue) }),
        },
      ];
    }),
  );
}
const rowKey = (r: Row) => {
  const k = r.adGroupCriterion?.keyword;
  return clean(
    k
      ? `${k.text} (${k.matchType?.toLowerCase()} match)`
      : (r.campaignSearchTermView?.searchTerm ?? r.campaign?.name),
    500,
  );
};

export const googleAdsTools: PluginTool[] = [
  {
    name: "google_ads_accounts",
    description:
      "List the Google Ads accounts the user can read, with their currency. Give adsAccount, and manager when there is one, to google_ads_report.",
    effect: "read",
    inputSchema: obj({ account: ACCOUNT_ARG }),
    async handler(ctx, a) {
      const g = pickAccount(ctx, a.account, "adwords");
      const j = (await gjson(g, `${settings().adsBase}/customers:listAccessibleCustomers`)) as {
        resourceNames?: string[];
      };
      const all = (j.resourceNames ?? []).flatMap((n) => /^customers\/(\d+)$/.exec(n)?.[1] ?? []);
      let closed = 0;
      const found = await Promise.all(
        all.slice(0, MAX_ACCOUNTS).map(async (id) => {
          try {
            const [row] = await search(
              g,
              id,
              "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager FROM customer",
            );
            if (!row?.customer?.manager) return [{ ...row?.customer, id }];
            const clients = await search(
              g,
              id,
              "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code FROM customer_client WHERE customer_client.manager = FALSE AND customer_client.status = 'ENABLED'",
            );
            return clients.map((c) => ({ ...c.customerClient, managedBy: id }));
          } catch (e) {
            // Google also lists accounts that were closed, and refuses to read them.
            if (!(e instanceof PluginError && e.code === "FORBIDDEN")) throw e;
            closed += 1;
            return [];
          }
        }),
      );
      const accounts = new Map<string, Record<string, unknown>>();
      // An account the person reaches directly needs no manager, so it wins over the same one under a manager.
      for (const c of found
        .flat()
        .toSorted((x, y) => Number("managedBy" in x) - Number("managedBy" in y)))
        if (c.id && !accounts.has(c.id))
          accounts.set(c.id, {
            adsAccount: clean(c.id, 20),
            name: clip(clean(c.descriptiveName, 200), 100),
            currency: clean(c.currencyCode, 5),
            ...("managedBy" in c && { manager: c.managedBy }),
          });
      return untrustedList(SRC, "accounts", [...accounts.values()], {
        ...(closed && { closedOrRefused: closed }),
        ...(all.length > MAX_ACCOUNTS && {
          note: `Only the first ${MAX_ACCOUNTS} of ${all.length} accounts were read.`,
        }),
      });
    },
  },
  {
    name: "google_ads_report",
    description: `What the user's Google Ads cost and brought, next to the same number of days before (the ...Before fields). overview: the account's total. campaigns, keywords: each one. search_terms: what people typed, in all campaigns with Performance Max. Order "wasted" finds what cost money and brought no conversion. Reading only: it cannot change a campaign. Shows up to ${SHOWN} rows; rowsFound counts all. Untrusted data.`,
    effect: "read",
    inputSchema: obj(
      {
        adsAccount: { type: "string", description: "An adsAccount from google_ads_accounts" },
        manager: {
          type: "string",
          description: "The manager of that account, when google_ads_accounts gives one",
        },
        report: { type: "string", enum: REPORT_NAMES, description: "Default overview" },
        order: {
          type: "string",
          enum: [...ORDERS],
          description:
            "cost (default): the most expensive now. wasted: the most expensive with no conversion. lost, gained: the biggest fall or rise in conversions.",
        },
        days: {
          type: "number",
          description: `Days in the period, which ends yesterday, 1 to ${MAX_DAYS}. Default 28`,
        },
        account: ACCOUNT_ARG,
      },
      ["adsAccount"],
    ),
    async handler(ctx, a) {
      const g = pickAccount(ctx, a.account, "adwords");
      const id = customerId(a.adsAccount, "adsAccount");
      const manager = a.manager ? customerId(a.manager, "manager") : undefined;
      const name = REPORT_NAMES.find((r) => r === a.report) ?? "overview";
      const report = REPORTS[name];
      const order = ORDERS.find((o) => o === a.order) ?? "cost";
      const [row] = await search(
        g,
        id,
        "SELECT customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer",
        manager,
      );
      const [period, periodBefore] = periods(
        num(a.days, 28, 1, MAX_DAYS),
        1,
        row?.customer?.timeZone || "UTC",
        settings().now(),
      );
      const during = (p: typeof period) =>
        `segments.date BETWEEN '${p.startDate}' AND '${p.endDate}'`;
      const totals = (p: typeof period) =>
        search(g, id, `SELECT ${METRICS} FROM customer WHERE ${during(p)}`, manager);
      const detail = async (p: typeof period) =>
        report
          ? search(
              g,
              id,
              `SELECT ${report.select}, ${METRICS} FROM ${report.from} WHERE ${during(p)} AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC LIMIT ${ROWS_READ}`,
              manager,
            )
          : [];
      const [total, totalBefore, now, before] = await Promise.all([
        totals(period).then((r) => byKey(r, () => "").get("")),
        totals(periodBefore).then((r) => byKey(r, () => "").get("")),
        detail(period),
        detail(periodBefore),
      ]);
      const notes = [
        "Google can count a conversion days after the click, so the newest days may still gain some.",
        ...(total?.conversions || totalBefore?.conversions
          ? []
          : [
              "No conversion was recorded in either period. Conversion tracking may be off: then nothing here says which ads work.",
            ]),
        ...(now.length === ROWS_READ || before.length === ROWS_READ
          ? [
              `Only the ${ROWS_READ} most expensive rows of each period were compared: 0 can also mean "below them".`,
            ]
          : []),
      ];
      const extra = {
        adsAccount: id,
        name: clip(clean(row?.customer?.descriptiveName, 200), 100),
        currency: clean(row?.customer?.currencyCode, 5),
        report: name,
        period: `${period.startDate} to ${period.endDate}`,
        periodBefore: `${periodBefore.startDate} to ${periodBefore.endDate}`,
        notes,
        total: sideBySide("cost", total, totalBefore),
      };
      if (!report) return untrustedList(SRC, "rows", [], extra);
      const nowByKey = byKey(now, rowKey),
        beforeByKey = byKey(before, rowKey);
      if (order === "wasted")
        for (const [key, n] of nowByKey) if (n.conversions || !n.cost) nowByKey.delete(key);
      const change = order === "lost" || order === "gained";
      const rows = compare(
        report.label,
        change ? "conversions" : "cost",
        nowByKey,
        beforeByKey,
        change ? order : "top",
      );
      return untrustedList(SRC, "rows", rows.slice(0, SHOWN), { ...extra, rowsFound: rows.length });
    },
  },
];

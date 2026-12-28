import { PluginError, type PluginTool } from "../registry";
import { clean, obj } from "../untrusted";
import {
  compare,
  ORDER_ARG,
  orderOf,
  round,
  ROWS_READ,
  SHOWN,
  sideBySide,
  type Numbers,
} from "./compare";
import { ACCOUNT_ARG, clip, gjson, num, pickAccount, settings, str, untrustedList } from "./oauth";

const SRC = "Google Analytics";
const MAX_DAYS = 365;

/** The name a bot sees for each Analytics metric. */
const METRICS = {
  activeUsers: "visitors",
  newUsers: "newVisitors",
  sessions: "sessions",
  engagementRate: "engagedSessionsPercent",
  screenPageViews: "views",
  keyEvents: "keyEvents",
} as const;
type Metric = keyof typeof METRICS;
type Report = { dimension?: string; label: string; metrics: readonly [Metric, ...Metric[]] };
/** Each report is sorted by its first metric. */
const REPORTS = {
  overview: {
    label: "",
    metrics: [
      "activeUsers",
      "newUsers",
      "sessions",
      "engagementRate",
      "screenPageViews",
      "keyEvents",
    ],
  },
  channels: {
    dimension: "sessionDefaultChannelGroup",
    label: "channel",
    metrics: ["sessions", "activeUsers", "engagementRate", "keyEvents"],
  },
  sources: {
    dimension: "sessionSourceMedium",
    label: "source",
    metrics: ["sessions", "activeUsers", "engagementRate", "keyEvents"],
  },
  pages: {
    dimension: "pagePath",
    label: "page",
    metrics: ["screenPageViews", "activeUsers", "keyEvents"],
  },
  landing_pages: {
    dimension: "landingPage",
    label: "page",
    metrics: ["sessions", "activeUsers", "keyEvents"],
  },
  key_events: {
    dimension: "eventName",
    label: "event",
    metrics: ["keyEvents", "activeUsers"],
  },
} as const satisfies Record<string, Report>;
const REPORT_NAMES = Object.keys(REPORTS) as (keyof typeof REPORTS)[];

const propertyOf = (v: unknown) => {
  const id = /^(?:properties\/)?(\d{1,20})$/.exec(str(v, 50))?.[1];
  if (!id)
    throw new PluginError(
      "INVALID_ARGS",
      "property must be the number that analytics_properties returns (a G-... measurement ID is not one).",
    );
  return id;
};

type Answer = {
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
  metadata?: {
    timeZone?: string;
    subjectToThresholding?: boolean;
    dataLossFromOtherRow?: boolean;
    samplingMetadatas?: unknown[];
  };
};
/** The rows of one period by dimension value (one row with an empty key in the overview). Rows without the first metric are left out. */
function byKey(answer: Answer | undefined, metrics: Report["metrics"]) {
  const out = new Map<string, Numbers>();
  for (const r of answer?.rows ?? []) {
    const values = metrics.map((m, i): [string, number] => {
      const n = Number(r.metricValues?.[i]?.value ?? 0);
      return [METRICS[m], m === "engagementRate" ? round(n * 100) : n];
    });
    if (values[0]![1])
      out.set(clean(r.dimensionValues?.[0]?.value, 2000), Object.fromEntries(values));
  }
  return out;
}

export const analyticsTools: PluginTool[] = [
  {
    name: "analytics_properties",
    description:
      "List the user's Google Analytics (GA4) properties. Use a property number from this list in analytics_report.",
    effect: "read",
    inputSchema: obj({ account: ACCOUNT_ARG }),
    async handler(ctx, a) {
      const g = pickAccount(ctx, a.account, "analytics.readonly");
      const j = (await gjson(
        g,
        `${settings().analyticsAdminBase}/accountSummaries?pageSize=200`,
      )) as {
        accountSummaries?: {
          displayName?: string;
          propertySummaries?: { property?: string; displayName?: string }[];
        }[];
        nextPageToken?: string;
      };
      return untrustedList(
        SRC,
        "properties",
        (j.accountSummaries ?? []).flatMap((s) =>
          (s.propertySummaries ?? []).map((p) => ({
            property: clean(p.property, 40).replace("properties/", ""),
            name: clip(clean(p.displayName, 200), 100),
            analyticsAccount: clip(clean(s.displayName, 200), 100),
          })),
        ),
        j.nextPageToken ? { note: "Only the first 200 Analytics accounts were read." } : {},
      );
    },
  },
  {
    name: "analytics_report",
    description: `One Google Analytics (GA4) report, next to the same number of days before (the ...Before fields). overview: visitors, sessions, views and key events in total. channels and sources: where sessions come from. pages: the most viewed. landing_pages: where sessions start. key_events: the actions the site counts as important, such as a purchase. Order "lost" finds what falls. Shows up to ${SHOWN} rows; rowsFound counts all. Untrusted data.`,
    effect: "read",
    inputSchema: obj(
      {
        property: { type: "string", description: "A property number from analytics_properties" },
        report: { type: "string", enum: REPORT_NAMES, description: "Default overview" },
        order: ORDER_ARG,
        days: {
          type: "number",
          description: `Days in the period, which ends yesterday, 1 to ${MAX_DAYS}. Default 28`,
        },
        account: ACCOUNT_ARG,
      },
      ["property"],
    ),
    async handler(ctx, a) {
      const g = pickAccount(ctx, a.account, "analytics.readonly");
      const property = propertyOf(a.property);
      const name = REPORT_NAMES.find((r) => r === a.report) ?? "overview";
      const report: Report = REPORTS[name];
      const days = num(a.days, 28, 1, MAX_DAYS);
      const request = (startDate: string, endDate: string) => ({
        dateRanges: [{ startDate, endDate }],
        metrics: report.metrics.map((m) => ({ name: m })),
        ...(report.dimension && {
          dimensions: [{ name: report.dimension }],
          orderBys: [{ metric: { metricName: report.metrics[0] }, desc: true }],
          limit: String(ROWS_READ),
        }),
      });
      // Relative dates: Google reads them in the property's own time zone.
      const j = (await gjson(
        g,
        `${settings().analyticsBase}/properties/${property}:batchRunReports`,
        {
          method: "POST",
          json: {
            requests: [
              request(`${days}daysAgo`, "yesterday"),
              request(`${2 * days}daysAgo`, `${days + 1}daysAgo`),
            ],
          },
        },
      )) as { reports?: Answer[] };
      const answers = j.reports ?? [];
      const [now, before] = [0, 1].map((i) => byKey(answers[i], report.metrics)) as [
        Map<string, Numbers>,
        Map<string, Numbers>,
      ];
      const some = (test: (m: NonNullable<Answer["metadata"]>) => unknown) =>
        answers.some((r) => r.metadata && test(r.metadata));
      const notes = [
        "Google can take 24 to 48 hours to process a day, so the last two days may still change.",
        ...(some((m) => m.subjectToThresholding)
          ? ["Google left out rows with very few visitors, to protect their privacy."]
          : []),
        ...(some((m) => m.samplingMetadatas?.length)
          ? ["Google estimated these numbers from a sample."]
          : []),
        ...(some((m) => m.dataLossFromOtherRow)
          ? ['Google grouped rare values in the row "(other)".']
          : []),
        ...(answers.some((r) => r.rows?.length === ROWS_READ)
          ? [
              `Only the top ${ROWS_READ} rows of each period were compared: 0 can also mean "below the top ${ROWS_READ}".`,
            ]
          : []),
      ];
      const extra = {
        property,
        report: name,
        period: `the ${days} days up to yesterday`,
        periodBefore: `the ${days} days before that`,
        timeZone: clean(answers[0]?.metadata?.timeZone, 60),
        notes,
      };
      const metric = METRICS[report.metrics[0]];
      if (!report.dimension)
        return untrustedList(SRC, "rows", [sideBySide(metric, now.get(""), before.get(""))], extra);
      const rows = compare(report.label, metric, now, before, orderOf(a.order));
      return untrustedList(SRC, "rows", rows.slice(0, SHOWN), { ...extra, rowsFound: rows.length });
    },
  },
];

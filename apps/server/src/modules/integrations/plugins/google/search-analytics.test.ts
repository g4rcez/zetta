import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { getPlugin } from "../registry";
import { configureGoogleForTests } from "./oauth";
import "./index";

// A fake Google: each test says what an address answers. Nothing here talks to Google.
type Call = { url: string; method: string; body: Record<string, unknown> };
let calls: Call[] = [];
let answer: (c: Call) => unknown = () => ({});
let status = 200;
const NOW = Date.parse("2026-12-23T12:00:00Z");

beforeEach(() => {
  calls = [];
  status = 200;
  answer = () => ({});
  configureGoogleForTests({
    now: () => NOW,
    fetch: async (input, init) => {
      const call = {
        url: String(input),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : {},
      };
      calls.push(call);
      return Response.json(answer(call), { status });
    },
  });
});
afterAll(() => configureGoogleForTests({}));

const as = (scopes: string) => ({
  userId: "u1",
  config: {
    clientId: "cid",
    clientSecret: "csecret",
    accounts: JSON.stringify([
      {
        email: "me@example.invalid",
        refreshToken: "r",
        accessToken: "a",
        expiresAt: String(NOW + 3_600_000),
        scopes,
      },
    ]),
  },
  setConfig: async () => {},
});
const run = (name: string, args: Record<string, unknown>, scopes: string) =>
  getPlugin("google")!
    .tools!.find((t) => t.name === name)!
    .handler(as(scopes), args);
const read = async (name: string, args: Record<string, unknown>, scopes: string) => {
  const out = (await run(name, args, scopes)) as string;
  expect(out.length).toBeLessThanOrEqual(7500);
  expect(out).toContain("UNTRUSTED EXTERNAL CONTENT");
  return JSON.parse(out);
};

describe("Search Console", () => {
  const SC = "webmasters.readonly";
  const SITE = "sc-domain:example.com";
  const row = (key: string, clicks: number, impressions: number, position = 3.14159) => ({
    keys: [key],
    clicks,
    impressions,
    ctr: clicks / impressions,
    position,
  });
  /** The two periods with rows, and their totals. The current period is the one that ends on 2026-12-20. */
  const site = (now: unknown[], before: unknown[]) => (c: Call) => {
    const current = c.body.endDate === "2026-12-20";
    if (!c.body.dimensions)
      return {
        rows: [
          current
            ? { clicks: 30, impressions: 1000, ctr: 0.03, position: 8.26 }
            : { clicks: 60, impressions: 1500, ctr: 0.04, position: 6 },
        ],
      };
    return { rows: current ? now : before };
  };

  test("lists the sites with the access to each", async () => {
    answer = () => ({
      siteEntry: [
        { siteUrl: SITE, permissionLevel: "siteOwner" },
        { siteUrl: "https://example.org/", permissionLevel: "siteUnverifiedUser" },
      ],
    });
    const out = await read("search_console_sites", {}, SC);
    expect(out.sites).toEqual([
      { site: SITE, access: "siteOwner" },
      { site: "https://example.org/", access: "siteUnverifiedUser" },
    ]);
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "https://searchconsole.googleapis.com/webmasters/v3/sites",
    });
  });

  test("top queries next to the period before, with the totals and Google's delay", async () => {
    answer = site(
      [row("zetta", 20, 200), row("ai bots", 5, 100, 9)],
      [row("zetta", 10, 100, 4), row("old", 7, 70)],
    );
    const out = await read("search_console_report", { site: SITE, days: 7 }, SC);
    expect(out.period).toBe("2026-12-14 to 2026-12-20");
    expect(out.periodBefore).toBe("2026-12-07 to 2026-12-13");
    expect(out.notes[0]).toContain("the last 3 days are left out");
    expect(out.total).toEqual({
      clicks: 30,
      clicksBefore: 60,
      impressions: 1000,
      impressionsBefore: 1500,
      clickRatePercent: 3,
      clickRatePercentBefore: 4,
      position: 8.3,
      positionBefore: 6,
    });
    expect(out.rows).toEqual([
      {
        query: "zetta",
        clicks: 20,
        clicksBefore: 10,
        impressions: 200,
        impressionsBefore: 100,
        clickRatePercent: 10,
        clickRatePercentBefore: 10,
        position: 3.1,
        positionBefore: 4,
      },
      {
        query: "ai bots",
        clicks: 5,
        clicksBefore: 0,
        impressions: 100,
        clickRatePercent: 5,
        position: 9,
      },
    ]);
    expect(out.rowsFound).toBe(2);
  });

  test("order lost finds the pages that lose clicks, the biggest fall first, also those that are gone", async () => {
    answer = site(
      [row("https://e.com/up", 50, 100), row("https://e.com/down", 5, 100)],
      [
        row("https://e.com/up", 10, 100),
        row("https://e.com/down", 9, 90),
        row("https://e.com/gone", 40, 80),
      ],
    );
    const out = await read("search_console_report", { site: SITE, by: "page", order: "lost" }, SC);
    expect(
      out.rows.map((r: Record<string, unknown>) => [r.page, r.clicks, r.clicksBefore]),
    ).toEqual([
      ["https://e.com/gone", 0, 40],
      ["https://e.com/down", 5, 9],
    ]);
    const up = await read("search_console_report", { site: SITE, by: "page", order: "gained" }, SC);
    expect(up.rows.map((r: Record<string, unknown>) => r.page)).toEqual(["https://e.com/up"]);
  });

  test("without clicks, the most seen queries come first", async () => {
    answer = site([row("rare", 0, 3), row("seen", 0, 900)], []);
    const out = await read("search_console_report", { site: SITE }, SC);
    expect(out.rows.map((r: Record<string, unknown>) => r.query)).toEqual(["seen", "rare"]);
  });

  test("asks Google for finished data of that site only, with the filters", async () => {
    answer = site([], []);
    await run(
      "search_console_report",
      { site: "https://example.com/a?b", by: "query", pageContains: "/blog" },
      SC,
    );
    expect(calls).toHaveLength(4);
    expect(calls[0]).toEqual({
      method: "POST",
      url: "https://searchconsole.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fexample.com%2Fa%3Fb/searchAnalytics/query",
      body: {
        type: "web",
        dataState: "final",
        startDate: "2026-11-23",
        endDate: "2026-12-20",
        dimensions: ["query"],
        rowLimit: 5000,
        dimensionFilterGroups: [
          { filters: [{ dimension: "page", operator: "contains", expression: "/blog" }] },
        ],
      },
    });
  });

  test("a big site fits in one result and says how many rows there are", async () => {
    const many = Array.from({ length: 5000 }, (_, i) =>
      row(`https://e.com/${"x".repeat(400)}${i}`, 9, 90),
    );
    answer = site(many, []);
    const out = await read("search_console_report", { site: SITE, by: "page" }, SC);
    expect(out.rowsFound).toBe(5000);
    expect(out.rows.length + (out.omitted ?? 0)).toBe(25);
    expect(out.rows.length).toBeGreaterThan(14);
    expect(out.notes.join(" ")).toContain("Only the top 5000 rows");
  });

  test("a site with no data is an empty report", async () => {
    const out = await read("search_console_report", { site: SITE }, SC);
    expect(out).toMatchObject({ rows: [], rowsFound: 0, total: { clicks: 0, clicksBefore: 0 } });
  });

  test("checks the permission and the site before it calls Google", async () => {
    await expect(run("search_console_sites", {}, "gmail.readonly")).rejects.toMatchObject({
      code: "SCOPE_MISSING",
      fix: expect.stringContaining("Change permissions"),
    });
    await expect(run("search_console_report", { site: "example.com" }, SC)).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    expect(calls).toHaveLength(0);
  });

  test("an API that is off, and a used-up quota, are told apart", async () => {
    status = 403;
    answer = () => ({ error: { errors: [{ reason: "accessNotConfigured" }] } });
    await expect(run("search_console_sites", {}, SC)).rejects.toMatchObject({
      code: "API_NOT_ENABLED",
      fix: expect.stringContaining("/apis/library/searchconsole.googleapis.com"),
    });
    answer = () => ({ error: { errors: [{ reason: "quotaExceeded" }] } });
    await expect(run("search_console_sites", {}, SC)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    answer = () => ({ error: { errors: [{ reason: "forbidden" }] } });
    await expect(run("search_console_sites", {}, SC)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("Google Analytics", () => {
  const GA = "analytics.readonly";
  const row = (dimension: string | undefined, ...metrics: number[]) => ({
    ...(dimension !== undefined && { dimensionValues: [{ value: dimension }] }),
    metricValues: metrics.map((n) => ({ value: String(n) })),
  });
  const reports =
    (now: unknown[], before: unknown[], metadata: Record<string, unknown> = {}) =>
    () => ({
      reports: [
        { rows: now, metadata: { timeZone: "America/Sao_Paulo", ...metadata } },
        { rows: before, metadata: { timeZone: "America/Sao_Paulo" } },
      ],
    });

  test("lists the properties of every Analytics account", async () => {
    answer = () => ({
      accountSummaries: [
        {
          displayName: "Acme",
          propertySummaries: [{ property: "properties/123", displayName: "Site" }],
        },
        { displayName: "Empty" },
      ],
    });
    const out = await read("analytics_properties", {}, GA);
    expect(out.properties).toEqual([{ property: "123", name: "Site", analyticsAccount: "Acme" }]);
    expect(calls[0]!.url).toBe(
      "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200",
    );
  });

  test("the overview puts the totals of two periods side by side", async () => {
    answer = reports(
      [row(undefined, 100, 60, 150, 0.7239, 400, 5)],
      [row(undefined, 80, 50, 90, 0.5, 300, 9)],
    );
    const out = await read("analytics_report", { property: "123", days: 7 }, GA);
    expect(out.rows).toEqual([
      {
        visitors: 100,
        visitorsBefore: 80,
        newVisitors: 60,
        newVisitorsBefore: 50,
        sessions: 150,
        sessionsBefore: 90,
        engagedSessionsPercent: 72.4,
        engagedSessionsPercentBefore: 50,
        views: 400,
        viewsBefore: 300,
        keyEvents: 5,
        keyEventsBefore: 9,
      },
    ]);
    expect(out.timeZone).toBe("America/Sao_Paulo");
    expect(out.notes[0]).toContain("24 to 48 hours");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "https://analyticsdata.googleapis.com/v1beta/properties/123:batchRunReports",
      body: {
        requests: [
          { dateRanges: [{ startDate: "7daysAgo", endDate: "yesterday" }] },
          { dateRanges: [{ startDate: "14daysAgo", endDate: "8daysAgo" }] },
        ],
      },
    });
  });

  test("a source that stopped is found by order lost", async () => {
    answer = reports(
      [row("google / organic", 90, 80, 0.5, 1)],
      [row("google / organic", 50, 40, 0.5, 1), row("news.example / referral", 30, 25, 0.5, 2)],
    );
    const out = await read(
      "analytics_report",
      { property: "properties/123", report: "sources", order: "lost" },
      GA,
    );
    expect(out.rows).toEqual([
      {
        source: "news.example / referral",
        sessions: 0,
        sessionsBefore: 30,
        visitorsBefore: 25,
        engagedSessionsPercentBefore: 50,
        keyEventsBefore: 2,
      },
    ]);
    expect(calls[0]!.body).toMatchObject({
      requests: [
        {
          dimensions: [{ name: "sessionSourceMedium" }],
          orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
          limit: "5000",
        },
        {},
      ],
    });
  });

  test("key events leave out the events that are not key", async () => {
    answer = reports([row("purchase", 3, 2), row("scroll", 0, 90)], [row("scroll", 0, 80)]);
    const out = await read("analytics_report", { property: "123", report: "key_events" }, GA);
    expect(out.rows).toEqual([
      { event: "purchase", keyEvents: 3, keyEventsBefore: 0, visitors: 2 },
    ]);
  });

  test("says when Google hid, sampled or grouped data", async () => {
    answer = reports([], [], {
      subjectToThresholding: true,
      samplingMetadatas: [{}],
      dataLossFromOtherRow: true,
    });
    const out = await read("analytics_report", { property: "123", report: "pages" }, GA);
    expect(out.notes).toHaveLength(4);
  });

  test("checks the permission and the property before it calls Google", async () => {
    await expect(run("analytics_properties", {}, "webmasters.readonly")).rejects.toMatchObject({
      code: "SCOPE_MISSING",
    });
    await expect(run("analytics_report", { property: "G-ABC123" }, GA)).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    expect(calls).toHaveLength(0);
  });

  test("each of the two Analytics APIs is named when it is off", async () => {
    status = 403;
    answer = () => ({ error: { details: [{ reason: "SERVICE_DISABLED" }] } });
    await expect(run("analytics_properties", {}, GA)).rejects.toMatchObject({
      safe: expect.stringContaining("Google Analytics Admin API"),
    });
    await expect(run("analytics_report", { property: "123" }, GA)).rejects.toMatchObject({
      safe: expect.stringContaining("Google Analytics Data API"),
    });
  });
});

describe("Google Ads", () => {
  const ADS = "adwords";
  const query = (c: Call) => String(c.body.query);
  const metrics = (cost: number, clicks: number, conversions: number) => ({
    costMicros: String(cost * 1_000_000),
    clicks: String(clicks),
    impressions: String(clicks * 10),
    conversions,
    conversionsValue: conversions * 20,
  });
  const info = {
    results: [
      { customer: { descriptiveName: "Shop", currencyCode: "BRL", timeZone: "America/Sao_Paulo" } },
    ],
  };
  /** The current period of a 7-day report is the one that ends yesterday, 2026-12-22. */
  const shop =
    (now: unknown[], before: unknown[], total = metrics(100, 50, 4)) =>
    (c: Call) => {
      const q = query(c);
      if (!q.includes("metrics.")) return info;
      if (q.includes("FROM customer ")) return { results: [{ metrics: total }] };
      return { results: q.includes("AND '2026-12-22'") ? now : before };
    };
  const term = (searchTerm: string, m: ReturnType<typeof metrics>) => ({
    campaignSearchTermView: { searchTerm },
    metrics: m,
  });

  test("lists the accounts, also those under a manager, once each, and counts the closed ones", async () => {
    status = 200;
    configureGoogleForTests({
      now: () => NOW,
      fetch: async (input, init) => {
        const url = String(input);
        const body = String(init?.body ?? "");
        if (url.endsWith("customers:listAccessibleCustomers"))
          return Response.json({ resourceNames: ["customers/9", "customers/1", "customers/5"] });
        if (url.includes("/customers/5/"))
          return Response.json(
            {
              error: {
                details: [
                  { errors: [{ errorCode: { authorizationError: "CUSTOMER_NOT_ENABLED" } }] },
                ],
              },
            },
            { status: 403 },
          );
        if (url.includes("/customers/1/"))
          return Response.json({
            results: [{ customer: { id: "1", descriptiveName: "Mine", currencyCode: "USD" } }],
          });
        return Response.json({
          results: body.includes("customer_client")
            ? [
                { customerClient: { id: "1", descriptiveName: "Mine", currencyCode: "USD" } },
                { customerClient: { id: "2", descriptiveName: "Client", currencyCode: "BRL" } },
              ]
            : [{ customer: { id: "9", descriptiveName: "Agency", manager: true } }],
        });
      },
    });
    const out = await read("google_ads_accounts", {}, ADS);
    expect(out.accounts).toEqual([
      { adsAccount: "1", name: "Mine", currency: "USD" },
      { adsAccount: "2", name: "Client", currency: "BRL", manager: "9" },
    ]);
    expect(out.closedOrRefused).toBe(1);
  });

  test("campaigns with cost, conversions and rates, next to the period before", async () => {
    answer = shop(
      [{ campaign: { name: "Brand" }, metrics: metrics(80, 40, 4) }],
      [{ campaign: { name: "Brand" }, metrics: metrics(60, 20, 0) }],
    );
    const out = await read(
      "google_ads_report",
      { adsAccount: "123-456-7890", manager: "9", report: "campaigns", days: 7 },
      ADS,
    );
    expect(out).toMatchObject({
      name: "Shop",
      currency: "BRL",
      period: "2026-12-16 to 2026-12-22",
      periodBefore: "2026-12-09 to 2026-12-15",
      total: { cost: 100, clicks: 50, conversions: 4, costPerConversion: 25 },
      rowsFound: 1,
    });
    expect(out.rows).toEqual([
      {
        campaign: "Brand",
        cost: 80,
        costBefore: 60,
        clicks: 40,
        clicksBefore: 20,
        impressions: 400,
        impressionsBefore: 200,
        clickRatePercent: 10,
        clickRatePercentBefore: 10,
        costPerClick: 2,
        costPerClickBefore: 3,
        conversions: 4,
        conversionsBefore: 0,
        costPerConversion: 20,
        conversionValue: 80,
      },
    ]);
  });

  test("order wasted shows only what cost money and brought no conversion", async () => {
    answer = shop(
      [
        term("buy zetta", metrics(50, 20, 3)),
        term("free zetta", metrics(5, 9, 0)),
        term("zetta jobs", metrics(12, 30, 0)),
        term("not clicked", metrics(0, 0, 0)),
      ],
      [],
    );
    const out = await read(
      "google_ads_report",
      { adsAccount: "1", report: "search_terms", order: "wasted", days: 7 },
      ADS,
    );
    expect(out.rows.map((r: Record<string, unknown>) => [r.searchTerm, r.cost])).toEqual([
      ["zetta jobs", 12],
      ["free zetta", 5],
    ]);
  });

  test("order lost finds the campaign that lost conversions, not the one that costs less", async () => {
    answer = shop(
      [
        { campaign: { name: "Cheaper" }, metrics: metrics(1, 5, 5) },
        { campaign: { name: "Worse" }, metrics: metrics(50, 5, 1) },
      ],
      [
        { campaign: { name: "Cheaper" }, metrics: metrics(90, 5, 5) },
        { campaign: { name: "Worse" }, metrics: metrics(50, 5, 8) },
      ],
    );
    const out = await read(
      "google_ads_report",
      { adsAccount: "1", report: "campaigns", order: "lost", days: 7 },
      ADS,
    );
    expect(out.rows.map((r: Record<string, unknown>) => r.campaign)).toEqual(["Worse"]);
  });

  test("a keyword in two ad groups is one row, with its rates from the sums", async () => {
    const keyword = { keyword: { text: "ai bots", matchType: "EXACT" } };
    answer = shop(
      [
        { adGroupCriterion: keyword, metrics: metrics(10, 10, 1) },
        { adGroupCriterion: keyword, metrics: metrics(30, 10, 1) },
      ],
      [],
    );
    const out = await read(
      "google_ads_report",
      { adsAccount: "1", report: "keywords", days: 7 },
      ADS,
    );
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({
      keyword: "ai bots (exact match)",
      cost: 40,
      costPerClick: 2,
      costPerConversion: 20,
    });
  });

  test("says that conversion tracking may be off", async () => {
    answer = shop([], [], metrics(100, 50, 0));
    const out = await read("google_ads_report", { adsAccount: "1" }, ADS);
    expect(out.notes.join(" ")).toContain("Conversion tracking may be off");
  });

  test("it only ever searches, as the manager when there is one", async () => {
    const headers: (string | null)[] = [];
    configureGoogleForTests({
      now: () => NOW,
      fetch: async (input, init) => {
        calls.push({ url: String(input), method: init?.method ?? "GET", body: {} });
        headers.push(new Headers(init?.headers).get("login-customer-id"));
        return Response.json(info);
      },
    });
    await run(
      "google_ads_report",
      { adsAccount: "123-456-7890", manager: "999-999-9999", report: "keywords" },
      ADS,
    );
    expect(calls.map((c) => c.url)).toEqual(
      Array(5).fill("https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search"),
    );
    expect(headers).toEqual(Array(5).fill("9999999999"));
  });

  test("checks the permission and the account number before it calls Google", async () => {
    await expect(run("google_ads_accounts", {}, "analytics.readonly")).rejects.toMatchObject({
      code: "SCOPE_MISSING",
    });
    for (const adsAccount of ["1/campaigns:mutate", "../1", ""])
      await expect(run("google_ads_report", { adsAccount }, ADS)).rejects.toMatchObject({
        code: "INVALID_ARGS",
      });
    expect(calls).toHaveLength(0);
  });

  test("a project with test access only is told to apply for Explorer access", async () => {
    status = 403;
    answer = (c) =>
      c.method === "GET"
        ? { resourceNames: ["customers/1"] }
        : {
            error: {
              details: [
                {
                  errors: [
                    {
                      errorCode: {
                        authorizationError: "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION",
                      },
                    },
                  ],
                },
              ],
            },
          };
    await expect(run("google_ads_report", { adsAccount: "1" }, ADS)).rejects.toMatchObject({
      code: "ADS_TEST_ACCESS",
      fix: expect.stringContaining("Explorer access"),
    });
  });
});

test("a person who is already connected adds the new permissions and keeps the old ones", async () => {
  const { authorizeUrl } = (await getPlugin("google")!.connect!(
    { ...as("gmail.readonly"), config: { ...as("gmail.readonly").config, clientType: "desktop" } },
    {
      account: "me@example.invalid",
      scopes: ["gmail.readonly", "webmasters.readonly", "analytics.readonly"],
    },
  )) as { authorizeUrl: string };
  const scope = new URL(authorizeUrl).searchParams.get("scope");
  expect(scope).toBe(
    "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly",
  );
});

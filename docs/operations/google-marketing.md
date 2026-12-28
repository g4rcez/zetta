# Google Search Console, Analytics and Ads (part of the Google plugin)

Bots see how your site does in Google Search, who visits it, and what your ads cost and bring.

- **Sign-in:** the same as the rest of the Google plugin: your own Google Cloud OAuth client, one or more Google accounts. Every tool takes an optional `account` (the email).
- **Reading only:** no tool can change a site, a property or a campaign, or spend money. For Search Console and Analytics, Google enforces it. Google Ads has no read-only permission, so there Zetta enforces it (see below).
- **Code:** `search-console.ts`, `analytics.ts`, `google-ads.ts` and `compare.ts` in `apps/server/src/modules/integrations/plugins/google/`, tests in `search-analytics.test.ts` (fake Google).

## Setup

1. In the Google Cloud project of your OAuth client, press **Enable** on these APIs. Each one is off until you do it:
   - Search Console: [Google Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com)
   - Analytics: [Google Analytics Data API](https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com) (the reports) **and** [Google Analytics Admin API](https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com) (the list of properties)
   - Google Ads: [Google Ads API](https://console.cloud.google.com/apis/library/googleads.googleapis.com). Then open the **Google Ads API Overview** page of the project and apply for **Explorer** access. Until Google approves it (mostly at once), the project can read test accounts only. No developer token is needed.
2. Open **Plugins > Google**, tick what you want under **Search Console**, **Analytics** and **Google Ads**, and sign in with Google.

**Already connected?** Everything you use now keeps working with no new sign-in. To add one of these, open **Change permissions** on the account, tick it, press **Update permissions** and sign in once.

The Google account must have access to the site in Search Console, to the property in Analytics, or to the account in Google Ads.

## Permissions

| Permission                                   | Google scope          | Tools                                           |
| -------------------------------------------- | --------------------- | ----------------------------------------------- |
| Search Console: Read your sites' search data | `webmasters.readonly` | `search_console_sites`, `search_console_report` |
| Analytics: Read your reports                 | `analytics.readonly`  | `analytics_properties`, `analytics_report`      |
| Google Ads: Read campaigns and costs         | `adwords`             | `google_ads_accounts`, `google_ads_report`      |

**`adwords` gives more than Zetta uses.** Google's consent page says that it can also change and delete campaigns. Zetta's code calls only the two methods that read. If that is not enough for you, connect a Google account that has **read-only access** in Google Ads: the API [follows that role](https://developers.google.com/google-ads/api/docs/oauth/access-model), so Google refuses changes too.

None of the scopes is on [Google's list of restricted scopes](https://support.google.com/cloud/answer/13464325), so none needs the yearly security assessment. Google marks _sensitive_ scopes only in the Cloud Console (Google Auth Platform > Data access). A sensitive scope shows an "unverified app" warning at sign-in, which you can pass because the client is your own; add your account as a test user. While the project is in "testing" mode, Google ends the sign-in after 7 days.

## What bots can ask

| Tool                    | Gives                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `search_console_sites`  | Your sites and your access to each                                                                                |
| `search_console_report` | Top queries or pages: clicks, impressions, click rate, position. Filters: part of a page address, part of a query |
| `analytics_properties`  | Your Analytics (GA4) properties                                                                                   |
| `analytics_report`      | One of `overview`, `channels`, `sources`, `pages`, `landing_pages`, `key_events`                                  |
| `google_ads_accounts`   | Your Ads accounts, also those under a manager account                                                             |
| `google_ads_report`     | One of `overview`, `campaigns`, `keywords`, `search_terms`: cost, clicks, conversions, cost per conversion        |

The reports cover the last 28 days, or the number of days you ask for, next to the same number of days before. The order is `top`, `lost` (the biggest fall first) or `gained`. Google Ads has its own orders: `cost`, `wasted` (cost money, brought no conversion), and `lost` or `gained` conversions. For example: "Which pages lost the most clicks from Google this month?" or "Which search terms waste my ad money?"

## Limits

- **Search Console data is late.** Google needs 2 to 3 days to finish a day, so reports end 3 days ago. A period is at most 240 days, because Google keeps 16 months.
- **Analytics data can still change.** Reports end yesterday, and Google can take 24 to 48 hours to process a day. Each report says this.
- **Google Ads conversions come late.** Reports end yesterday, but Google can count a conversion days after the click.
- A result shows up to 25 rows, fewer when the text is long, and says how many there are. Zetta compares the top 5000 rows of each period.
- Google leaves out rare search queries, so the rows can add up to less than the total. Analytics reports say when Google hid, sampled or grouped data.
- Google's quotas ([Search Console](https://developers.google.com/webmaster-tools/limits), [Analytics](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas)) are free and far above normal use. Over a quota, the bot says to try again later.
- Google Ads allows 2,880 operations a day with Explorer access. A report uses 3 to 5. Zetta uses version 26 of the API; Google ends a version about 12 months after its release ([dates](https://developers.google.com/google-ads/api/docs/sunset-dates)), so a Zetta that is not updated loses this service then.

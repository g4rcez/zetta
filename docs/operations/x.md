# X (Twitter) plugin

The `x` plugin lets bots read your X account and search recent posts. If you allow it, bots can also post and reply as you. It uses the [X API v2](https://docs.x.com/x-api) with **your own X app** (OAuth 2.0 with PKCE). There is no MCP server and no server-wide key.

1. Open [console.x.com](https://console.x.com), create an app and add credits. **Set a spending limit there**: X has no free plan (see Cost).
2. In the app's authentication settings, turn on OAuth 2.0, choose **Web App**, and add `<your Zetta address>/api/plugins/x/callback` as the callback URL. The base is `ZETTA_OAUTH_REDIRECT_BASE` when it is set, else `ZETTA_SERVER_URL`. If bots will post, give the app read and write access.
3. Studio > Plugins > **X (Twitter)** > Install. Paste the OAuth 2.0 Client ID and Client Secret, and choose whether bots may post.
4. Press **Connect**, then switch the plugin on for the bots that may use it.

## What bots can do

| Tool            | Does                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `my_posts`      | Your posts                                                                                         |
| `my_mentions`   | Posts that mention you                                                                             |
| `my_bookmarks`  | Your bookmarks                                                                                     |
| `home_timeline` | Posts of the accounts you follow                                                                   |
| `search_posts`  | Posts of the last 7 days, with X's search operators (`from:name`, `"phrase"`, `conversation_id:…`) |
| `read_post`     | One post in full, from its id or link                                                              |
| `create_post`   | A post or a reply. Needs **Allow posting**                                                         |

Lists return 10 posts a page. Text from X is untrusted: it is cleaned, clipped and labelled as data.

**Allow posting** is off by default. Zetta asks X for permission to publish only when it is on, so changing it signs you out and you connect again. A post follows the approval rules for public posts.

When you share a bot, the people you share it with do not use your X account unless you choose that for the bot.

## Cost

X charges your developer account for each item it returns. Prices on 2026-12-23, from [X's price list](https://docs.x.com/x-api/getting-started/pricing):

| Action                                                          | Price       |
| --------------------------------------------------------------- | ----------- |
| Read your own posts, mentions or bookmarks (you own the app)    | $0.001 each |
| Read other posts (`search_posts`, `home_timeline`, `read_post`) | $0.005 each |
| Publish a post                                                  | $0.015      |
| Publish a post that contains a link                             | $0.20       |

Zetta also asks X for the author's name with each post. X lists a user at $0.010 and does not say if this counts, so compare the first charges in the console.

Zetta allows 60 reads and 10 posts an hour for each person. These limits start again when the server restarts, so the spending limit at X is the one that protects your money.

## Limits set by X

- An app can reply only when the author of that post mentioned you or quoted you.
- Quote posts need an Enterprise plan, so the plugin does not offer them.

Code: `apps/server/src/modules/integrations/plugins/x.ts`, tests in `x.test.ts` (faked API).

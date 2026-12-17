# Connected apps (Composio)

One Composio project API key, hundreds of apps (GitHub, Slack, Gmail, Notion, ...) with Composio-managed sign-in. Each person brings their own key and signs in to the apps with their own accounts; Zetta stores the API key sealed in the plugin's configuration and never the apps' tokens, which Composio keeps. Code: `apps/server/src/modules/integrations/plugins/composio/`.

## Browsing and connecting

**Connected apps** (`/connected-apps`, under Tools) lists every app the person's Composio project offers, with their own state on each: on their list, signed in or not. Search text and category are in the address. **Connect** adds the app to the person's list and sends them to Composio's page to sign in; the callback is checked against the attempt they started (single use, ten minutes) and against Composio's own answer that the account is active. **Disconnect** removes the sign-in at Composio.

The catalog is read through the plugin's `connect` action `catalog` (options `query`, `category`, `cursor`, `limit`; answers `{ items, nextCursor, categories, total }`). Composio is asked for its whole toolkit list once per ten minutes for each API key (up to five pages of a thousand); search, category and paging are then done on that list, so a person's clicks do not count against their Composio plan. The categories come from what Composio sends with each app; one it does not send is simply not filterable. `add` puts one app of that list on the person's allowlist (at most 50), leaving their other settings as they are.

## What a bot may do

Bots reach the apps through the plugin's meta tools, so the prompt does not grow with the catalog: `composio_toolkits`, `composio_search`, `composio_tool_schema`, `composio_connect`, and three that run a tool:

| Tool               | Runs                                                                                                                 | Effect | Needs                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------- |
| `composio_read`    | a tool Composio tags `readOnlyHint`                                                                                  | read   | the toolkit on the list, connected |
| `composio_execute` | a tool that creates, updates or deletes                                                                              | write  | the above, and Allow actions       |
| `composio_send`    | a tool that puts something in front of other people in the person's name (send, reply, post, publish, invite, share) | send   | the above, and Allow actions       |

A Composio tool runs only through the tool that matches its effect (`classify.ts`). The class is read from Composio's tags and the tool's slug: only a tool tagged read-only (and not destructive) is a read, a slug with a send word after the toolkit's name is a send, and everything else, known or not, is a write. A call through the wrong tool is refused with the right one named. The effect decides which card a bot's call waits behind: writes and sends follow the approval rules of every plugin tool, and a send is shown as who gets what, as a mail would be. `composio_execute` and `composio_send` are classified by the tool they run, not by their own name (`chat/ask-first.ts`, `workspace-rules/facts.ts`).

Which bots may use Composio at all is the plugin's own switch, per bot (Plugins > Composio). The list of apps and Allow actions are the person's, not per bot.

## Limits

- Per-user: the allowlist, the sign-ins and the sessions are the person's own (the Composio session's `user_id` is the Zetta user).
- The allowlist holds at most 50 apps. The catalog shows at most 60 apps a page.
- Composio documents the toolkit list's fields but not what is inside a category; the reader accepts a bare name or a record with a slug and a name and shows no categories otherwise.

# Plugins with a sign-in: Railway, Neon, Stripe, PostHog, Supabase and Vercel

These plugins use the vendor's own MCP server. There is no app to create and no key to paste.

## Connect

1. Open Studio > Plugins, choose the plugin and install it. Choose **Shared** to set it up once for the workspace (administrators only).
2. Click **Connect**. The vendor's page opens. Sign in, and choose what Zetta may do.
3. Choose the bots that may use it.

Zetta needs an address the vendor can send you back to: `https://`, or `http://localhost` on one computer. It is `ZETTA_OAUTH_REDIRECT_BASE`, or `ZETTA_SERVER_URL` when that is empty. A plain `http://` network address does not work.

Each workspace has its own sign-in. If you are in two workspaces, connect in each one; they may use different vendor accounts.

## What each vendor lets you limit

| Plugin             | On its consent page                                      | Good to know                                                                                                                                 |
| ------------------ | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Neon               | Read only, one project, groups of tools                  | Choose Read only unless a bot must change data.                                                                                              |
| Railway            | Which workspaces                                         | The bot can deploy and change what is in them. Disconnect makes Zetta forget the sign-in; revoke Zetta in your Railway account settings too. |
| Stripe             | Which accounts or sandboxes, and the permissions in each | Every sign-in ends after 14 days: connect again. Stripe itself asks a person to confirm refunds and money movements.                         |
| PostHog            | Which projects                                           | A personal API key works too, in the plugin's settings. A saved key stays in use until a sign-in is finished, which then replaces it.        |
| Supabase (sign-in) | Which organization                                       | It only reads, and gets no API keys, so the tool that lists them is refused.                                                                 |
| Vercel (sign-in)   | Which teams                                              | See "Vercel on a public address" below.                                                                                                      |

## Two plugins for Vercel, two for Supabase

The plugins named only **Vercel** and **Supabase** use a token you paste, and keep their own tools and limits ([Vercel](vercel.md), [Supabase](supabase.md)). The **(sign-in)** ones use the vendor's own server. Use one of the two for a bot. For a bot that must change data in Supabase, use the one with the token and turn on SQL writes.

## Vercel on a public address

Vercel lets an app register itself only with a localhost address. With an `https://` address, Zetta gives Vercel the address of a small public file instead: `/api/plugins/vercel-mcp/client.json`. Vercel must be able to read it from the internet, so this does not work on a private network. The file holds the name "Zetta" and the return address, nothing about a workspace or a person.

All workspaces of the server are then one app at Vercel. Removing Zetta in your Vercel account may therefore end your sign-in in each of them.

## Approval

These tools follow the rules of every MCP server. In a Claude Code run a bot uses them **without an approval card**. To limit a bot, choose its tools in its settings > Plugins & MCP, or add a rule in Studio > Rules.

## Problems

- **"The ... sign-in ended"**: it expired, or it was revoked at the vendor. Connect again.
- **"only signs in to an https address"**: see the address above.
- A long Claude Code run can outlive its token. The server then refuses its calls until the next message.

Code: `apps/server/src/modules/integrations/plugins/mcp-oauth.ts` and `catalog.ts`. Tests: `mcp-oauth.test.ts` and `mcp-sign-in.integration.test.ts` (faked vendor).

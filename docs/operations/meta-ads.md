# Meta Ads plugin

Bots read how your Facebook and Instagram ads do, through [Meta's own MCP server](https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-overview): spend and results, trends, unusual changes, audiences, tracking problems, and competitors' ads in the public Ad Library.

## Setup

1. At [developers.facebook.com/apps](https://developers.facebook.com/apps), create an app (or open one) and add the use case **Create & manage ads with ads MCP server**.
2. In the settings of your Meta business, create a [system user](https://developers.facebook.com/docs/business-management-apis/system-users) with the **Employee** role. Meta's server refuses the Admin role. Give it your ad accounts, to view only.
3. Generate a token for that system user and your app, with **only** `ads_read` and `ads_mcp_management`.
4. Open **Plugins > Meta Ads**, paste the token, and switch the plugin on for the bots that may use it.

Click-to-connect does not work here: Meta lets only apps that it knows register themselves.

## Reading only

Meta's server can also create, change and activate ads, and an active ad spends money. Two things keep bots from it:

- **Zetta** uses a fixed list of 27 tools that read. Every other tool is hidden from the bot and refused, also when the bot may use "all tools" and in Claude Code runs. A new tool of Meta's is off until Zetta adds it.
- **Your token.** Without `ads_management`, it has no permission to manage ads. Do not add it. Meta's documents do not say what each tool checks, so do not rely on this alone.

## Limits

- Some reading tools can need more permissions than `ads_read`. Meta then answers with an error, and the other tools keep working.
- If Meta stops accepting the token, generate a new one and paste it in the plugin's settings.
- Code: one entry in `apps/server/src/modules/integrations/plugins/catalog.ts` (`onlyTools`), enforced in `mcp.ts`.

# Semrush plugin

Bots research keywords, competitors, backlinks, traffic and paid search through [Semrush's own MCP server](https://developer.semrush.com/api/v4/semrush-mcp/overview/).

1. You need a Semrush plan with API units: Pro, Guru or Semrush One, or a units package on the higher plans ([list](https://developer.semrush.com/api/v4/semrush-mcp/access/)).
2. Create a **Version 4 API key** at [semrush.com/accounts/api-keys/active](https://www.semrush.com/accounts/api-keys/active) and choose the **Read-only** permission. Semrush then refuses any change to your projects. Zetta cannot see which permission a key has.
3. Open **Plugins > Semrush**, paste the key, and switch the plugin on for the bots that may use it.

- **Cost:** each report uses API units of your allowance, and a broad question can run several reports. Ask for few rows.
- **Code:** one entry in `apps/server/src/modules/integrations/plugins/catalog.ts`. Semrush wants `Authorization: Apikey <key>`, which the entry's `scheme` sets.

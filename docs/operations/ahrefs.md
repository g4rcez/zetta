# Ahrefs plugin

Bots research keywords, backlinks, rankings and competitors, and read site audits, through [Ahrefs' own MCP server](https://docs.ahrefs.com/mcp/docs/introduction).

1. You need a paid Ahrefs plan, Lite or higher.
2. Create an **MCP key** at [app.ahrefs.com/account/api-keys](https://app.ahrefs.com/account/api-keys). An ordinary API key works only on an Enterprise plan.
3. Open **Plugins > Ahrefs**, paste the key, and switch the plugin on for the bots that may use it.

- **Cost:** each call uses API units of your monthly allowance. A key that you create yourself has no limit of its own: set one in Ahrefs' API keys report.
- **Reading only:** Zetta asks Ahrefs for the groups of tools that read (Site Explorer, competitive analysis, keywords, search results, Rank Tracker, Site Audit, your usage). The `management` group, which changes projects and keyword lists, is left out.
- **Terms:** Ahrefs supports its MCP server for AI agents and does not permit custom scripts or standalone clients on it. Read [its terms of use](https://docs.ahrefs.com/mcp/docs/introduction) before you automate many calls.
- **Code:** one entry in `apps/server/src/modules/integrations/plugins/catalog.ts`.

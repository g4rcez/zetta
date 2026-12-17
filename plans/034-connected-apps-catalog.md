# 034. Connected apps catalog

**Goal:** one place to browse and connect many apps, each bound to the person's own account and usable by bots under the existing permission model.

## What exists today

- A Composio plugin is already built: `apps/server/src/modules/integrations/plugins/composio/` (`index.ts`, `api.ts`, `tools.ts`). It uses a tool-router session per user and Connect Links. Its meta tools are `composio_toolkits`, `composio_search`, `composio_tool_schema`, `composio_read`, `composio_execute` and `composio_connect`. It gates by a per-user toolkit allowlist and an `allowWrite` switch. UI: `apps/web/src/features/plugins/composio-connect.tsx`.
- Plugin model: `PluginDef` in `plugins/registry.ts`, per-user `mcp_server` rows, `bot_integration` (`toolsMode`, `allowedTools`, `accountUse`), secrets sealed in `connection`.
- `integrations/tool-search.ts` replaces large tool sets with a `search_tools` meta tool above `toolSearchThreshold`.

The gap is discovery and polish, not a new provider.

## Implementation

1. **Discovery pass first (small).** List what the plugin page offers today and what a person must know or type to connect an app through Composio.
2. **Browsable catalog.** A server endpoint that lists toolkits (cached, searchable, paginated `{items,nextCursor}`) from the Composio API. The web page shows cards with category, connected state and a Connect button that opens the Connect Link. Reuse the `plugin-icon.tsx` mapping with a generic fallback icon. Search text and category live in the URL.
3. **Effect classification.** Map each toolkit tool to `read | write | send` (the existing `PluginTool.effect`), so writes and sends follow the Approve card rules. Default to `write` when unknown.
4. **Binding.** Selecting an app for a bot uses `bot_integration`. Show which apps each person has connected.
5. **Prompt size.** Respect `toolSearchThreshold` so a large catalog does not bloat the prompt.
6. **Docs.** Update `docs/operations/composio.md`.

## Tests

- Catalog cache and pagination.
- Effect classification defaults.
- Per-user isolation of connections.
- Allowlist enforced.

## Verify

Connect one app from the catalog, bind it to a bot, run a read and a write, and confirm the write waits for approval.

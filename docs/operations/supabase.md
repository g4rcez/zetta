# Supabase plugin

- **Sign-in:** Personal access token.
- **Tools:** projects, tables, sql.
- **Code:** `apps/server/src/modules/integrations/plugins/supabase.ts`, tests in `new-plugins.test.ts` (faked API).

To sign in instead of pasting a token, see [Supabase (sign-in)](mcp-sign-in.md), a separate plugin that only reads.

SQL is read-only by default: one SELECT/WITH/EXPLAIN/SHOW statement, no stacked statements. Turn on "SQL writes" in the plugin to allow changes. Calls go only to https://api.supabase.com/v1.

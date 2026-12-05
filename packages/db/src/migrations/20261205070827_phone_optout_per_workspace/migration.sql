-- The do-not-call list becomes one per workspace that still blocks for all (docs/decisions/workspaces.md). What was on it goes to the
-- operator's workspace, the first: nobody loses a block, and whoever kept the list until now keeps it.
ALTER TABLE "zetta"."phone_optout" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
UPDATE "zetta"."phone_optout" SET "workspace_id" = (SELECT "id" FROM "zetta"."workspace" ORDER BY "created_at", "id" LIMIT 1);--> statement-breakpoint
ALTER TABLE "zetta"."phone_optout" ALTER COLUMN "workspace_id" SET DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid);--> statement-breakpoint
ALTER TABLE "zetta"."phone_optout" ALTER COLUMN "workspace_id" SET NOT NULL;--> statement-breakpoint
DROP INDEX "zetta"."phone_optout_e164_key";--> statement-breakpoint
CREATE UNIQUE INDEX "phone_optout_e164_key" ON "zetta"."phone_optout" ("e164","workspace_id");--> statement-breakpoint
ALTER TABLE "zetta"."phone_optout" ADD CONSTRAINT "phone_optout_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."phone_optout" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "zetta"."phone_optout" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."phone_optout" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));--> statement-breakpoint
-- The block check reads every workspace's entries (`tenant.scan`): a number on any list is called by none.
CREATE POLICY "workspace_scan" ON "zetta"."phone_optout" FOR SELECT USING (current_setting('app.workspace_id', true) = '*');

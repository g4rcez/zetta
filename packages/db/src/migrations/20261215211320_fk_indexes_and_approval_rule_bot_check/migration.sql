CREATE INDEX "routine_trigger_event_run_id_idx" ON "zetta"."routine_trigger_event" ("run_id");--> statement-breakpoint
CREATE INDEX "workspace_rule_created_by_user_id_idx" ON "zetta"."workspace_rule" ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "workspace_rule_updated_by_user_id_idx" ON "zetta"."workspace_rule" ("updated_by_user_id");--> statement-breakpoint
ALTER TABLE "zetta"."approval_rule" ADD CONSTRAINT "approval_rule_bot_check" CHECK ("bot_id" is not null or "kind" = 'own_account');
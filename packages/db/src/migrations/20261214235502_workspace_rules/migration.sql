CREATE TABLE "zetta"."workspace_rule" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"effect" text NOT NULL,
	"description" text NOT NULL,
	"condition" jsonb NOT NULL,
	"state" text DEFAULT 'enabled' NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_rule_effect_check" CHECK ("effect" in ('forbid', 'ask', 'permit')),
	CONSTRAINT "workspace_rule_state_check" CHECK ("state" in ('enabled', 'disabled')),
	CONSTRAINT "workspace_rule_description_check" CHECK (length("description") between 1 and 300),
	CONSTRAINT "workspace_rule_condition_check" CHECK (jsonb_typeof("condition") = 'object' and octet_length("condition"::text) <= 16384)
);
--> statement-breakpoint
ALTER TABLE "zetta"."audit_event" ADD COLUMN "rule_id" uuid;--> statement-breakpoint
ALTER TABLE "zetta"."audit_event" ADD COLUMN "rule_description" text;--> statement-breakpoint
CREATE INDEX "workspace_rule_workspace_idx" ON "zetta"."workspace_rule" ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "zetta"."workspace_rule" ADD CONSTRAINT "workspace_rule_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."workspace_rule" ADD CONSTRAINT "workspace_rule_created_by_user_id_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "zetta"."user"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."workspace_rule" ADD CONSTRAINT "workspace_rule_updated_by_user_id_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "zetta"."user"("id") ON DELETE SET NULL ON UPDATE RESTRICT;
--> statement-breakpoint
ALTER TABLE "zetta"."workspace_rule" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."workspace_rule" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."workspace_rule" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

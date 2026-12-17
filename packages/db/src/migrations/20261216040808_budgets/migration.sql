CREATE TABLE "zetta"."bot_budget" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"bot_id" uuid PRIMARY KEY,
	"monthly_limit_micro_usd" bigint NOT NULL,
	"warn_at_percent" integer DEFAULT 80 NOT NULL,
	"on_limit" text DEFAULT 'pause' NOT NULL,
	"updated_by_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_budget_limit_check" CHECK ("monthly_limit_micro_usd" > 0),
	CONSTRAINT "bot_budget_warn_check" CHECK ("warn_at_percent" between 1 and 100),
	CONSTRAINT "bot_budget_on_limit_check" CHECK ("on_limit" in ('pause', 'warn'))
);
--> statement-breakpoint
CREATE TABLE "zetta"."bot_spend" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"bot_id" uuid,
	"period" text,
	"spent_micro_usd" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_spend_pkey" PRIMARY KEY("bot_id","period"),
	CONSTRAINT "bot_spend_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "bot_spend_spent_check" CHECK ("spent_micro_usd" >= 0)
);
--> statement-breakpoint
ALTER TABLE "zetta"."audit_event" ADD COLUMN "cost_micro_usd" bigint;--> statement-breakpoint
ALTER TABLE "zetta"."audit_event" ADD COLUMN "cost_source" text;--> statement-breakpoint
CREATE INDEX "bot_budget_updated_by_user_id_idx" ON "zetta"."bot_budget" ("updated_by_user_id");--> statement-breakpoint
ALTER TABLE "zetta"."bot_budget" ADD CONSTRAINT "bot_budget_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_budget" ADD CONSTRAINT "bot_budget_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "zetta"."bot"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_budget" ADD CONSTRAINT "bot_budget_updated_by_user_id_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "zetta"."user"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_spend" ADD CONSTRAINT "bot_spend_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_spend" ADD CONSTRAINT "bot_spend_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "zetta"."bot"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
--> statement-breakpoint
ALTER TABLE "zetta"."bot_budget" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."bot_budget" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."bot_budget" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."bot_spend" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."bot_spend" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."bot_spend" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

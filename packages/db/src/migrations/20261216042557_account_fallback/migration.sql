CREATE TABLE "zetta"."bot_engine_fallback" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"bot_id" uuid,
	"user_id" text,
	"account_id" uuid NOT NULL,
	"position" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_engine_fallback_pkey" PRIMARY KEY("bot_id","user_id","position"),
	CONSTRAINT "bot_engine_fallback_position_check" CHECK ("position" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "zetta"."engine_account_cooldown" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"account_id" uuid PRIMARY KEY,
	"until_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"window_kind" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "engine_account_cooldown_reason_check" CHECK ("reason" in ('quota', 'rate_limit', 'auth'))
);
--> statement-breakpoint
CREATE INDEX "bot_engine_fallback_user_id_idx" ON "zetta"."bot_engine_fallback" ("user_id");--> statement-breakpoint
CREATE INDEX "bot_engine_fallback_account_id_idx" ON "zetta"."bot_engine_fallback" ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_engine_fallback_account_unique" ON "zetta"."bot_engine_fallback" ("bot_id","user_id","account_id");--> statement-breakpoint
ALTER TABLE "zetta"."bot_engine_fallback" ADD CONSTRAINT "bot_engine_fallback_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_engine_fallback" ADD CONSTRAINT "bot_engine_fallback_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "zetta"."bot"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_engine_fallback" ADD CONSTRAINT "bot_engine_fallback_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_engine_fallback" ADD CONSTRAINT "bot_engine_fallback_account_id_engine_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "zetta"."engine_account"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."engine_account_cooldown" ADD CONSTRAINT "engine_account_cooldown_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."engine_account_cooldown" ADD CONSTRAINT "engine_account_cooldown_account_id_engine_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "zetta"."engine_account"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
--> statement-breakpoint
ALTER TABLE "zetta"."bot_engine_fallback" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."bot_engine_fallback" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."bot_engine_fallback" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."engine_account_cooldown" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."engine_account_cooldown" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."engine_account_cooldown" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

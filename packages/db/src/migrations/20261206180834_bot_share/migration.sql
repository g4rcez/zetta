CREATE TABLE "zetta"."bot_share" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"bot_id" uuid,
	"user_id" text,
	"granted_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_share_pkey" PRIMARY KEY("bot_id","user_id")
);
--> statement-breakpoint
CREATE INDEX "bot_share_user_id_idx" ON "zetta"."bot_share" ("user_id");--> statement-breakpoint
CREATE INDEX "bot_share_granted_by_user_id_idx" ON "zetta"."bot_share" ("granted_by_user_id");--> statement-breakpoint
ALTER TABLE "zetta"."bot_share" ADD CONSTRAINT "bot_share_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_share" ADD CONSTRAINT "bot_share_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_share" ADD CONSTRAINT "bot_share_granted_by_user_id_user_id_fkey" FOREIGN KEY ("granted_by_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_share" ADD CONSTRAINT "bot_share_bot_id_workspace_fkey" FOREIGN KEY ("bot_id","workspace_id") REFERENCES "zetta"."bot"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."bot_share" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."bot_share" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."bot_share" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

CREATE TABLE "zetta"."chief_brief" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid),
	"owner_user_id" text,
	"conversation_id" uuid,
	"slot_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"digest" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chief_brief_pkey" PRIMARY KEY("workspace_id","owner_user_id")
);
--> statement-breakpoint
ALTER TABLE "zetta"."attention_item" ADD COLUMN "urgency" text DEFAULT 'today' NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."attention_item" ADD COLUMN "feedback" text;--> statement-breakpoint
ALTER TABLE "zetta"."user_preference" ADD COLUMN "brief_mode" text DEFAULT 'on' NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."user_preference" ADD COLUMN "brief_days" integer[] DEFAULT '{1,2,3,4,5}'::integer[] NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."user_preference" ADD COLUMN "brief_at" text DEFAULT '08:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."user_preference" ADD COLUMN "brief_every_hours" integer DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."user_preference" ADD COLUMN "raising_paused_bots" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."chief_brief" ADD CONSTRAINT "chief_brief_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."chief_brief" ADD CONSTRAINT "chief_brief_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "zetta"."user"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."user_preference" ADD CONSTRAINT "user_preference_brief_at_check" CHECK ("brief_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');--> statement-breakpoint
ALTER TABLE "zetta"."user_preference" ADD CONSTRAINT "user_preference_brief_every_hours_check" CHECK ("brief_every_hours" between 0 and 12);--> statement-breakpoint
-- Cards raised before urgency existed: approvals and failures are `now`, the rest stays `today` (the kinds of `urgencyOf`, packages/core/src/attention-kinds.ts).
UPDATE "zetta"."attention_item" SET "urgency" = 'now' WHERE "kind" IN ('proposal', 'permission_request', 'device_approval', 'run_paused', 'send_held', 'sign_in', 'room_failed', 'routine_failed', 'routine_blocked', 'trigger_failing', 'workflow_failed', 'connection_lost', 'inbound_stopped', 'background_failed', 'agenda_reminder');
--> statement-breakpoint
ALTER TABLE "zetta"."chief_brief" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."chief_brief" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."chief_brief" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

CREATE TABLE "zetta"."routine_trigger_event" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"trigger_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"event_key" text NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"payload" jsonb,
	"state" text NOT NULL,
	"verdict" text DEFAULT 'none' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"run_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checking_at" timestamp with time zone,
	CONSTRAINT "routine_trigger_event_excerpt_check" CHECK (length("excerpt") <= 2000),
	CONSTRAINT "routine_trigger_event_reason_check" CHECK (length("reason") <= 300)
);
--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger" ADD COLUMN "condition" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "routine_trigger_event_key" ON "zetta"."routine_trigger_event" ("trigger_id","event_key");--> statement-breakpoint
CREATE INDEX "routine_trigger_event_trigger_idx" ON "zetta"."routine_trigger_event" ("trigger_id","received_at");--> statement-breakpoint
CREATE INDEX "routine_trigger_event_owner_user_id_idx" ON "zetta"."routine_trigger_event" ("owner_user_id");--> statement-breakpoint
CREATE INDEX "routine_trigger_event_open_idx" ON "zetta"."routine_trigger_event" ("received_at") WHERE "state" in ('received', 'checking', 'waiting');--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger_event" ADD CONSTRAINT "routine_trigger_event_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger_event" ADD CONSTRAINT "routine_trigger_event_trigger_id_routine_trigger_id_fkey" FOREIGN KEY ("trigger_id") REFERENCES "zetta"."routine_trigger"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger_event" ADD CONSTRAINT "routine_trigger_event_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger_event" ADD CONSTRAINT "routine_trigger_event_run_id_routine_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "zetta"."routine_run"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger" ADD CONSTRAINT "routine_trigger_condition_check" CHECK (length("condition") <= 500);--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger_event" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."routine_trigger_event" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."routine_trigger_event" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

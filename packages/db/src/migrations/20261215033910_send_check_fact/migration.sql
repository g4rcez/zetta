CREATE TABLE "zetta"."send_check_fact" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"conversation_id" uuid,
	"bot_id" uuid,
	"salt" bytea NOT NULL,
	"hashes" bytea DEFAULT decode('', 'hex') NOT NULL,
	"coverage" text NOT NULL,
	"last_turn" text DEFAULT 'reported' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "send_check_fact_pkey" PRIMARY KEY("conversation_id","bot_id"),
	CONSTRAINT "send_check_fact_coverage_check" CHECK ("coverage" in ('whole', 'partial')),
	CONSTRAINT "send_check_fact_last_turn_check" CHECK ("last_turn" in ('reported', 'unreported')),
	CONSTRAINT "send_check_fact_salt_check" CHECK (octet_length("salt") = 8),
	CONSTRAINT "send_check_fact_hashes_check" CHECK (octet_length("hashes") <= 786432 and octet_length("hashes") % 6 = 0)
);
--> statement-breakpoint
CREATE INDEX "send_check_fact_bot_idx" ON "zetta"."send_check_fact" ("bot_id");--> statement-breakpoint
ALTER TABLE "zetta"."send_check_fact" ADD CONSTRAINT "send_check_fact_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."send_check_fact" ADD CONSTRAINT "send_check_fact_conversation_id_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "zetta"."conversation"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."send_check_fact" ADD CONSTRAINT "send_check_fact_bot_id_workspace_fkey" FOREIGN KEY ("bot_id","workspace_id") REFERENCES "zetta"."bot"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."send_check_fact" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."send_check_fact" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."send_check_fact" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

CREATE TABLE "zetta"."audit_seal" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid),
	"seq" integer,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"first_event_id" uuid,
	"last_event_id" uuid,
	"event_count" integer NOT NULL,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL,
	"signature" text NOT NULL,
	"key_id" uuid NOT NULL,
	"events_pruned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_seal_pkey" PRIMARY KEY("workspace_id","seq"),
	CONSTRAINT "audit_seal_seq_check" CHECK ("seq" >= 1),
	CONSTRAINT "audit_seal_period_check" CHECK ("period_end" > "period_start"),
	CONSTRAINT "audit_seal_count_check" CHECK ("event_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "zetta"."audit_signing_key" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"status" text DEFAULT 'active' NOT NULL,
	"public_key" text NOT NULL,
	"sealed_private_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_signing_key_status_check" CHECK ("status" in ('active', 'retired'))
);
--> statement-breakpoint
CREATE INDEX "audit_workspace_created_idx" ON "zetta"."audit_event" ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_seal_period_idx" ON "zetta"."audit_seal" ("workspace_id","period_end");--> statement-breakpoint
CREATE INDEX "audit_seal_key_id_idx" ON "zetta"."audit_seal" ("key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_signing_key_one_active_idx" ON "zetta"."audit_signing_key" ("status") WHERE "status" = 'active';--> statement-breakpoint
ALTER TABLE "zetta"."audit_seal" ADD CONSTRAINT "audit_seal_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."audit_seal" ADD CONSTRAINT "audit_seal_key_id_audit_signing_key_id_fkey" FOREIGN KEY ("key_id") REFERENCES "zetta"."audit_signing_key"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."audit_seal" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."audit_seal" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."audit_seal" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

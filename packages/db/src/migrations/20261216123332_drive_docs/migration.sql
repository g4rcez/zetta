CREATE TABLE "zetta"."doc_revision" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"node_id" uuid,
	"number" integer,
	"content" text NOT NULL,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_revision_pkey" PRIMARY KEY("node_id","number"),
	CONSTRAINT "doc_revision_number_check" CHECK ("number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "zetta"."doc_update" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"node_id" uuid,
	"seq" bigint,
	"update" bytea NOT NULL,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_update_pkey" PRIMARY KEY("node_id","seq"),
	CONSTRAINT "doc_update_size_check" CHECK (octet_length("update") <= 8388608)
);
--> statement-breakpoint
CREATE TABLE "zetta"."drive_doc" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"node_id" uuid PRIMARY KEY,
	"seq" bigint DEFAULT 0 NOT NULL,
	"snapshot_seq" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_doc_node_workspace_unique" UNIQUE("node_id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "zetta"."drive_share" ADD COLUMN "role" text DEFAULT 'read' NOT NULL;--> statement-breakpoint
CREATE INDEX "doc_revision_user_id_idx" ON "zetta"."doc_revision" ("user_id");--> statement-breakpoint
CREATE INDEX "doc_update_user_id_idx" ON "zetta"."doc_update" ("user_id");--> statement-breakpoint
ALTER TABLE "zetta"."doc_revision" ADD CONSTRAINT "doc_revision_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."doc_revision" ADD CONSTRAINT "doc_revision_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "zetta"."user"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."doc_revision" ADD CONSTRAINT "doc_revision_node_id_workspace_fkey" FOREIGN KEY ("node_id","workspace_id") REFERENCES "zetta"."drive_doc"("node_id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."doc_update" ADD CONSTRAINT "doc_update_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."doc_update" ADD CONSTRAINT "doc_update_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "zetta"."user"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."doc_update" ADD CONSTRAINT "doc_update_node_id_workspace_fkey" FOREIGN KEY ("node_id","workspace_id") REFERENCES "zetta"."drive_doc"("node_id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_doc" ADD CONSTRAINT "drive_doc_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_doc" ADD CONSTRAINT "drive_doc_node_id_workspace_fkey" FOREIGN KEY ("node_id","workspace_id") REFERENCES "zetta"."drive_node"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_share" ADD CONSTRAINT "drive_share_role_check" CHECK ("role" in ('read', 'edit'));
--> statement-breakpoint
ALTER TABLE "zetta"."drive_doc" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."drive_doc" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."drive_doc" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."doc_update" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."doc_update" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."doc_update" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."doc_revision" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."doc_revision" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."doc_revision" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

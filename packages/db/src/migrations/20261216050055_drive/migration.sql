CREATE TABLE "zetta"."drive_node" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"parent_id" uuid,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"artifact_id" uuid,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_node_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "drive_node_name_check" CHECK (length(btrim("name")) between 1 and 255 and position('/' in "name") = 0),
	CONSTRAINT "drive_node_kind_check" CHECK ("kind" in ('folder', 'file')),
	CONSTRAINT "drive_node_visibility_check" CHECK ("visibility" in ('private', 'workspace', 'people')),
	CONSTRAINT "drive_node_file_check" CHECK (("kind" = 'file' and "artifact_id" is not null) or ("kind" = 'folder' and "artifact_id" is null)),
	CONSTRAINT "drive_node_size_check" CHECK ("size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "zetta"."drive_share" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"node_id" uuid,
	"user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_share_pkey" PRIMARY KEY("node_id","user_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "drive_node_name_unique" ON "zetta"."drive_node" ("workspace_id","owner_user_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name")) WHERE "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "drive_node_parent_idx" ON "zetta"."drive_node" ("parent_id");--> statement-breakpoint
CREATE INDEX "drive_node_owner_idx" ON "zetta"."drive_node" ("owner_user_id","deleted_at");--> statement-breakpoint
CREATE INDEX "drive_node_artifact_idx" ON "zetta"."drive_node" ("artifact_id");--> statement-breakpoint
CREATE INDEX "drive_share_user_id_idx" ON "zetta"."drive_share" ("user_id");--> statement-breakpoint
ALTER TABLE "zetta"."drive_node" ADD CONSTRAINT "drive_node_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_node" ADD CONSTRAINT "drive_node_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_node" ADD CONSTRAINT "drive_node_artifact_id_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "zetta"."artifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_node" ADD CONSTRAINT "drive_node_parent_id_workspace_fkey" FOREIGN KEY ("parent_id","workspace_id") REFERENCES "zetta"."drive_node"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_share" ADD CONSTRAINT "drive_share_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_share" ADD CONSTRAINT "drive_share_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."drive_share" ADD CONSTRAINT "drive_share_node_id_workspace_fkey" FOREIGN KEY ("node_id","workspace_id") REFERENCES "zetta"."drive_node"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;
--> statement-breakpoint
ALTER TABLE "zetta"."drive_node" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."drive_node" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."drive_node" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."drive_share" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."drive_share" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."drive_share" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

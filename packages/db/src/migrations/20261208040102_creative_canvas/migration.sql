CREATE TABLE "zetta"."canvas" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_user_id" text NOT NULL,
	"title" text NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"team_role" text DEFAULT 'view' NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "canvas_visibility_check" CHECK ("visibility" in ('private', 'people', 'team')),
	CONSTRAINT "canvas_team_role_check" CHECK ("team_role" in ('view', 'edit')),
	CONSTRAINT "canvas_title_check" CHECK (length("title") between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "zetta"."canvas_asset" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"canvas_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size" bigint NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zetta"."canvas_edge" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"canvas_id" uuid NOT NULL,
	"source" uuid NOT NULL,
	"source_handle" text,
	"target" uuid NOT NULL,
	"target_handle" text,
	"kind" text DEFAULT 'link' NOT NULL,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_edge_kind_check" CHECK ("kind" in ('link', 'reference', 'flow'))
);
--> statement-breakpoint
CREATE TABLE "zetta"."canvas_node" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"canvas_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" text,
	"x" double precision DEFAULT 0 NOT NULL,
	"y" double precision DEFAULT 0 NOT NULL,
	"w" double precision,
	"h" double precision,
	"z" integer DEFAULT 0 NOT NULL,
	"parent_id" uuid,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_node_canvas_id_id_unique" UNIQUE("canvas_id","id"),
	CONSTRAINT "canvas_node_kind_check" CHECK ("kind" in ('chat', 'bot', 'room', 'image', 'note', 'sketch', 'memory', 'artifact', 'frame', 'plugin', 'workflow'))
);
--> statement-breakpoint
CREATE TABLE "zetta"."canvas_share" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"canvas_id" uuid,
	"user_id" text,
	"role" text DEFAULT 'view' NOT NULL,
	"granted_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_share_pkey" PRIMARY KEY("canvas_id","user_id"),
	CONSTRAINT "canvas_share_role_check" CHECK ("role" in ('view', 'edit'))
);
--> statement-breakpoint
CREATE INDEX "canvas_owner_user_id_idx" ON "zetta"."canvas" ("owner_user_id","updated_at");--> statement-breakpoint
CREATE INDEX "canvas_workspace_visibility_idx" ON "zetta"."canvas" ("workspace_id","visibility");--> statement-breakpoint
CREATE INDEX "canvas_asset_canvas_id_idx" ON "zetta"."canvas_asset" ("canvas_id");--> statement-breakpoint
CREATE INDEX "canvas_asset_owner_user_id_idx" ON "zetta"."canvas_asset" ("owner_user_id");--> statement-breakpoint
CREATE INDEX "canvas_edge_canvas_id_idx" ON "zetta"."canvas_edge" ("canvas_id");--> statement-breakpoint
CREATE INDEX "canvas_edge_source_idx" ON "zetta"."canvas_edge" ("canvas_id","source");--> statement-breakpoint
CREATE INDEX "canvas_edge_target_idx" ON "zetta"."canvas_edge" ("canvas_id","target");--> statement-breakpoint
CREATE INDEX "canvas_node_canvas_id_idx" ON "zetta"."canvas_node" ("canvas_id");--> statement-breakpoint
CREATE INDEX "canvas_node_ref_idx" ON "zetta"."canvas_node" ("kind","ref_id");--> statement-breakpoint
CREATE INDEX "canvas_node_updated_by_user_id_idx" ON "zetta"."canvas_node" ("updated_by_user_id");--> statement-breakpoint
CREATE INDEX "canvas_share_user_id_idx" ON "zetta"."canvas_share" ("user_id");--> statement-breakpoint
CREATE INDEX "canvas_share_granted_by_user_id_idx" ON "zetta"."canvas_share" ("granted_by_user_id");--> statement-breakpoint
ALTER TABLE "zetta"."canvas" ADD CONSTRAINT "canvas_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas" ADD CONSTRAINT "canvas_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_asset" ADD CONSTRAINT "canvas_asset_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_asset" ADD CONSTRAINT "canvas_asset_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_asset" ADD CONSTRAINT "canvas_asset_canvas_id_workspace_fkey" FOREIGN KEY ("canvas_id","workspace_id") REFERENCES "zetta"."canvas"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_edge" ADD CONSTRAINT "canvas_edge_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_edge" ADD CONSTRAINT "canvas_edge_canvas_id_workspace_fkey" FOREIGN KEY ("canvas_id","workspace_id") REFERENCES "zetta"."canvas"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_edge" ADD CONSTRAINT "canvas_edge_source_fkey" FOREIGN KEY ("canvas_id","source") REFERENCES "zetta"."canvas_node"("canvas_id","id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_edge" ADD CONSTRAINT "canvas_edge_target_fkey" FOREIGN KEY ("canvas_id","target") REFERENCES "zetta"."canvas_node"("canvas_id","id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_node" ADD CONSTRAINT "canvas_node_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_node" ADD CONSTRAINT "canvas_node_updated_by_user_id_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "zetta"."user"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_node" ADD CONSTRAINT "canvas_node_canvas_id_workspace_fkey" FOREIGN KEY ("canvas_id","workspace_id") REFERENCES "zetta"."canvas"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_share" ADD CONSTRAINT "canvas_share_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_share" ADD CONSTRAINT "canvas_share_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_share" ADD CONSTRAINT "canvas_share_granted_by_user_id_user_id_fkey" FOREIGN KEY ("granted_by_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."canvas_share" ADD CONSTRAINT "canvas_share_canvas_id_workspace_fkey" FOREIGN KEY ("canvas_id","workspace_id") REFERENCES "zetta"."canvas"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;
--> statement-breakpoint
ALTER TABLE "zetta"."canvas" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."canvas" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."canvas" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_share" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_share" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."canvas_share" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_node" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_node" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."canvas_node" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_edge" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_edge" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."canvas_edge" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_asset" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."canvas_asset" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."canvas_asset" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

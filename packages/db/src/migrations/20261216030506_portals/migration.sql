CREATE TABLE "zetta"."portal" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_user_id" text NOT NULL,
	"name" text NOT NULL,
	"project_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "portal_name_check" CHECK (length(btrim("name")) between 1 and 120),
	CONSTRAINT "portal_status_check" CHECK ("status" in ('active', 'paused', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "zetta"."portal_access" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"portal_id" uuid NOT NULL,
	"token_hash" text NOT NULL CONSTRAINT "portal_access_token_hash_unique" UNIQUE,
	"label" text NOT NULL,
	"role" text DEFAULT 'viewer' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_access_label_check" CHECK (length(btrim("label")) between 1 and 120),
	CONSTRAINT "portal_access_role_check" CHECK ("role" in ('viewer', 'approver'))
);
--> statement-breakpoint
CREATE TABLE "zetta"."portal_item" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"portal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"review_id" uuid,
	"task_id" uuid,
	"state" text DEFAULT 'shown' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_item_review_unique" UNIQUE("portal_id","review_id"),
	CONSTRAINT "portal_item_task_unique" UNIQUE("portal_id","task_id"),
	CONSTRAINT "portal_item_kind_check" CHECK ("kind" in ('review', 'task')),
	CONSTRAINT "portal_item_state_check" CHECK ("state" in ('shown', 'approved', 'changes_requested')),
	CONSTRAINT "portal_item_ref_check" CHECK (("kind" = 'review' and "review_id" is not null and "task_id" is null)
        or ("kind" = 'task' and "task_id" is not null and "review_id" is null))
);
--> statement-breakpoint
CREATE INDEX "portal_owner_updated_idx" ON "zetta"."portal" ("owner_user_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "portal_project_id_idx" ON "zetta"."portal" ("project_id");--> statement-breakpoint
CREATE INDEX "portal_access_portal_id_idx" ON "zetta"."portal_access" ("portal_id");--> statement-breakpoint
CREATE INDEX "portal_item_review_id_idx" ON "zetta"."portal_item" ("review_id");--> statement-breakpoint
CREATE INDEX "portal_item_task_id_idx" ON "zetta"."portal_item" ("task_id");--> statement-breakpoint
ALTER TABLE "zetta"."portal" ADD CONSTRAINT "portal_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal" ADD CONSTRAINT "portal_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal" ADD CONSTRAINT "portal_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "zetta"."project"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal_access" ADD CONSTRAINT "portal_access_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal_access" ADD CONSTRAINT "portal_access_portal_id_workspace_fkey" FOREIGN KEY ("portal_id","workspace_id") REFERENCES "zetta"."portal"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal_item" ADD CONSTRAINT "portal_item_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal_item" ADD CONSTRAINT "portal_item_review_id_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "zetta"."review"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal_item" ADD CONSTRAINT "portal_item_task_id_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "zetta"."task"("id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."portal_item" ADD CONSTRAINT "portal_item_portal_id_workspace_fkey" FOREIGN KEY ("portal_id","workspace_id") REFERENCES "zetta"."portal"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;
--> statement-breakpoint
ALTER TABLE "zetta"."portal" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."portal" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."portal" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."portal_access" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."portal_access" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."portal_access" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."portal_item" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."portal_item" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."portal_item" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
-- A link is found by the hash of its token across workspaces (`tenant.scan`), and only read: the work that follows runs in the portal's own workspace.
CREATE POLICY "workspace_scan" ON "zetta"."portal_access" FOR SELECT USING (current_setting('app.workspace_id', true) = '*');

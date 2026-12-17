CREATE TABLE "zetta"."review" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"owner_user_id" text NOT NULL,
	"bot_id" uuid,
	"project_id" uuid,
	"task_id" uuid,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'in_review' NOT NULL,
	"current_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "review_title_check" CHECK (length(btrim("title")) between 1 and 200),
	CONSTRAINT "review_kind_check" CHECK ("kind" in ('video', 'image')),
	CONSTRAINT "review_status_check" CHECK ("status" in ('draft', 'in_review', 'changes_requested', 'approved'))
);
--> statement-breakpoint
CREATE TABLE "zetta"."review_note" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"review_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"author_kind" text NOT NULL,
	"author_user_id" text,
	"author_bot_id" uuid,
	"external_name" text,
	"anchor_kind" text DEFAULT 'none' NOT NULL,
	"time_ms" integer,
	"x" double precision,
	"y" double precision,
	"w" double precision,
	"h" double precision,
	"body" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_note_body_check" CHECK (length(btrim("body")) between 1 and 2000),
	CONSTRAINT "review_note_author_check" CHECK (("author_kind" = 'person' and "author_user_id" is not null)
        or ("author_kind" = 'bot' and "author_bot_id" is not null)
        or ("author_kind" = 'external' and "external_name" is not null and length(btrim("external_name")) between 1 and 80)),
	CONSTRAINT "review_note_status_check" CHECK ("status" in ('open', 'resolved')),
	CONSTRAINT "review_note_resolved_check" CHECK (("status" = 'resolved') = ("resolved_at" is not null)),
	CONSTRAINT "review_note_anchor_check" CHECK (("anchor_kind" = 'none' and "time_ms" is null and "x" is null and "y" is null and "w" is null and "h" is null)
        or ("anchor_kind" = 'time' and "time_ms" >= 0 and "x" is null and "y" is null and "w" is null and "h" is null)
        or ("anchor_kind" = 'point' and ("time_ms" is null or "time_ms" >= 0) and "x" between 0 and 1 and "y" between 0 and 1 and "w" is null and "h" is null)
        or ("anchor_kind" = 'region' and ("time_ms" is null or "time_ms" >= 0) and "x" between 0 and 1 and "y" between 0 and 1 and "w" > 0 and "h" > 0 and "x" + "w" <= 1 and "y" + "h" <= 1))
);
--> statement-breakpoint
CREATE TABLE "zetta"."review_version" (
	"workspace_id" uuid DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid) NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"review_id" uuid NOT NULL,
	"artifact_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"change_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_version_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "review_version_number_unique" UNIQUE("review_id","number"),
	CONSTRAINT "review_version_number_check" CHECK ("number" >= 1),
	CONSTRAINT "review_version_note_check" CHECK (length("change_note") <= 1000)
);
--> statement-breakpoint
CREATE INDEX "review_owner_updated_idx" ON "zetta"."review" ("owner_user_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "review_bot_id_idx" ON "zetta"."review" ("bot_id");--> statement-breakpoint
CREATE INDEX "review_project_id_idx" ON "zetta"."review" ("project_id");--> statement-breakpoint
CREATE INDEX "review_task_id_idx" ON "zetta"."review" ("task_id");--> statement-breakpoint
CREATE INDEX "review_note_review_id_idx" ON "zetta"."review_note" ("review_id","created_at");--> statement-breakpoint
CREATE INDEX "review_note_version_id_idx" ON "zetta"."review_note" ("version_id");--> statement-breakpoint
CREATE INDEX "review_note_author_user_id_idx" ON "zetta"."review_note" ("author_user_id");--> statement-breakpoint
CREATE INDEX "review_note_author_bot_id_idx" ON "zetta"."review_note" ("author_bot_id");--> statement-breakpoint
CREATE INDEX "review_version_artifact_id_idx" ON "zetta"."review_version" ("artifact_id");--> statement-breakpoint
ALTER TABLE "zetta"."review" ADD CONSTRAINT "review_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review" ADD CONSTRAINT "review_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review" ADD CONSTRAINT "review_bot_id_bot_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "zetta"."bot"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review" ADD CONSTRAINT "review_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "zetta"."project"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review" ADD CONSTRAINT "review_task_id_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "zetta"."task"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_note" ADD CONSTRAINT "review_note_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_note" ADD CONSTRAINT "review_note_author_user_id_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "zetta"."user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_note" ADD CONSTRAINT "review_note_author_bot_id_bot_id_fkey" FOREIGN KEY ("author_bot_id") REFERENCES "zetta"."bot"("id") ON DELETE SET NULL ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_note" ADD CONSTRAINT "review_note_review_id_workspace_fkey" FOREIGN KEY ("review_id","workspace_id") REFERENCES "zetta"."review"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_note" ADD CONSTRAINT "review_note_version_id_workspace_fkey" FOREIGN KEY ("version_id","workspace_id") REFERENCES "zetta"."review_version"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_version" ADD CONSTRAINT "review_version_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_version" ADD CONSTRAINT "review_version_artifact_id_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "zetta"."artifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review_version" ADD CONSTRAINT "review_version_review_id_workspace_fkey" FOREIGN KEY ("review_id","workspace_id") REFERENCES "zetta"."review"("id","workspace_id") ON DELETE CASCADE ON UPDATE RESTRICT;--> statement-breakpoint
ALTER TABLE "zetta"."review" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."review" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."review" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."review_version" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."review_version" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."review_version" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
ALTER TABLE "zetta"."review_note" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."review_note" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."review_note" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));

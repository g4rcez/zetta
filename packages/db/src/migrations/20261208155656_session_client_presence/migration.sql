ALTER TABLE "zetta"."session" ADD COLUMN "client" text DEFAULT 'browser' NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."session" ADD COLUMN "last_active_at" timestamp;
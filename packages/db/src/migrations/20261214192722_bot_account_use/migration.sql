ALTER TABLE "zetta"."audit_event" ADD COLUMN "account_owner" text;--> statement-breakpoint
ALTER TABLE "zetta"."bot_integration" ADD COLUMN "account_use" text DEFAULT 'each_person' NOT NULL;--> statement-breakpoint
ALTER TABLE "zetta"."approval_rule" ALTER COLUMN "bot_id" DROP NOT NULL;
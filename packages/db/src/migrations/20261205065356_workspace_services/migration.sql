CREATE TABLE "zetta"."workspace_services" (
	"workspace_id" uuid PRIMARY KEY DEFAULT cast(nullif(current_setting('app.workspace_id', true), '') as uuid),
	"transcribe_provider" text DEFAULT 'local' NOT NULL,
	"transcribe_model" text DEFAULT '' NOT NULL,
	"transcribe_language" text DEFAULT '' NOT NULL,
	"transcribe_base_url" text DEFAULT '' NOT NULL,
	"transcribe_connection_id" uuid,
	"speech_provider" text DEFAULT 'browser' NOT NULL,
	"speech_base_url" text DEFAULT '' NOT NULL,
	"speech_model" text DEFAULT '' NOT NULL,
	"speech_voice" text DEFAULT '' NOT NULL,
	"speech_language" text DEFAULT '' NOT NULL,
	"speech_connection_id" uuid,
	"mail_provider" text DEFAULT 'off' NOT NULL,
	"mail_domain" text DEFAULT '' NOT NULL,
	"mail_connection_id" uuid,
	"mail_cursor" text,
	"phone_provider" text DEFAULT 'off' NOT NULL,
	"phone_connection_id" uuid,
	"phone_public_key" text DEFAULT '' NOT NULL,
	"phone_application_id" text DEFAULT '' NOT NULL,
	"phone_request_mode" text DEFAULT 'off' NOT NULL,
	"phone_countries" text DEFAULT '' NOT NULL,
	"phone_max_numbers" integer DEFAULT 5 NOT NULL,
	"phone_max_call_minutes" integer DEFAULT 30 NOT NULL,
	"phone_daily_minutes_per_bot" integer DEFAULT 60 NOT NULL,
	"phone_daily_calls_per_bot" integer DEFAULT 20 NOT NULL,
	"phone_twilio" text DEFAULT 'off' NOT NULL,
	"phone_twilio_account_sid" text DEFAULT '' NOT NULL,
	"phone_twilio_connection_id" uuid,
	"phone_default_provider" text DEFAULT 'telnyx' NOT NULL,
	"waha_url" text DEFAULT '' NOT NULL,
	"waha_connection_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_services_speech_check" CHECK (length("speech_base_url") <= 512 and length("speech_model") <= 100 and length("speech_voice") <= 100 and length("speech_language") <= 35),
	CONSTRAINT "workspace_services_mail_check" CHECK ("mail_provider" in ('off', 'resend') and length("mail_domain") <= 253 and ("mail_cursor" is null or length("mail_cursor") <= 200)),
	CONSTRAINT "workspace_services_phone_check" CHECK ("phone_provider" in ('off', 'telnyx') and "phone_request_mode" in ('off', 'owner_request', 'operator_approval') and length("phone_public_key") <= 200 and length("phone_application_id") <= 100 and length("phone_countries") <= 200),
	CONSTRAINT "workspace_services_phone_twilio_check" CHECK ("phone_twilio" in ('off', 'on') and "phone_default_provider" in ('telnyx', 'twilio') and length("phone_twilio_account_sid") <= 34),
	CONSTRAINT "workspace_services_phone_limits_check" CHECK ("phone_max_numbers" between 0 and 1000 and "phone_max_call_minutes" between 1 and 240 and "phone_daily_minutes_per_bot" between 0 and 1440 and "phone_daily_calls_per_bot" between 0 and 1000),
	CONSTRAINT "workspace_services_waha_check" CHECK (length("waha_url") <= 512)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_services_mail_domain_key" ON "zetta"."workspace_services" (lower("mail_domain")) WHERE "mail_domain" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_services_phone_application_key" ON "zetta"."workspace_services" ("phone_application_id") WHERE "phone_application_id" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_services_phone_twilio_account_key" ON "zetta"."workspace_services" ("phone_twilio_account_sid") WHERE "phone_twilio_account_sid" <> '';--> statement-breakpoint
ALTER TABLE "zetta"."workspace_services" ADD CONSTRAINT "workspace_services_workspace_id_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "zetta"."workspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;--> statement-breakpoint
-- Each workspace brings its own accounts (docs/decisions/workspaces.md). What the single installation row held goes where it works: every
-- key, with the account settings that belong to it, to the workspace that holds the key's connection (the first workspace when it needs no
-- key), and the choices that need no account to every workspace. The old columns stay. Nothing is written when nothing was saved.
-- The wall also holds the login that runs migrations unless it is a superuser, so the block looks into one workspace at a time.
DO $$
DECLARE
  s zetta.installation_settings%ROWTYPE;
  saved boolean;
  waha text;
  first uuid;
  was text := coalesce(current_setting('app.workspace_id', true), '');
  w record;
  keys uuid[];
  homes uuid[];
  i int;
  names constant text[] := ARRAY['transcribe', 'speech', 'mail', 'phone', 'phone_twilio', 'waha'];
  h_transcribe boolean;
  h_speech boolean;
  h_mail boolean;
  h_phone boolean;
  h_twilio boolean;
  h_waha boolean;
BEGIN
  SELECT * INTO s FROM zetta.installation_settings WHERE id = 1;
  saved := FOUND;
  SELECT value #>> '{}' INTO waha FROM zetta.setting WHERE key = 'wahaUrl' AND scope_kind = 'installation';
  SELECT id INTO first FROM zetta.workspace ORDER BY created_at, id LIMIT 1;
  IF first IS NULL OR (NOT saved AND coalesce(waha, '') = '') THEN
    RETURN;
  END IF;

  keys := ARRAY[s.transcribe_connection_id, s.speech_connection_id, s.mail_connection_id, s.phone_connection_id, s.phone_twilio_connection_id, s.waha_connection_id];
  homes := ARRAY[NULL, NULL, NULL, NULL, NULL, NULL]::uuid[];
  FOR w IN SELECT id FROM zetta.workspace LOOP
    PERFORM set_config('app.workspace_id', w.id::text, true);
    FOR i IN 1..6 LOOP
      IF keys[i] IS NOT NULL AND EXISTS (SELECT 1 FROM zetta.connection c WHERE c.id = keys[i] AND c.workspace_id = w.id) THEN
        homes[i] := w.id;
      END IF;
    END LOOP;
  END LOOP;
  FOR i IN 1..6 LOOP
    IF keys[i] IS NOT NULL AND homes[i] IS NULL THEN
      RAISE EXCEPTION 'installation_settings.%_connection_id names connection %, which no workspace holds. Set that column to NULL and run the migration again.', names[i], keys[i];
    END IF;
    homes[i] := coalesce(homes[i], first);
  END LOOP;

  FOR w IN SELECT id FROM zetta.workspace WHERE status <> 'deleted' OR id = ANY (homes) LOOP
    PERFORM set_config('app.workspace_id', w.id::text, true);
    h_transcribe := w.id = homes[1];
    h_speech := w.id = homes[2];
    h_mail := w.id = homes[3];
    h_phone := w.id = homes[4];
    h_twilio := w.id = homes[5];
    h_waha := w.id = homes[6];
    IF saved THEN
      INSERT INTO zetta.workspace_services (
        workspace_id,
        transcribe_provider, transcribe_model, transcribe_language, transcribe_base_url, transcribe_connection_id,
        speech_provider, speech_base_url, speech_model, speech_voice, speech_language, speech_connection_id,
        mail_provider, mail_domain, mail_connection_id, mail_cursor,
        phone_provider, phone_connection_id, phone_public_key, phone_application_id, phone_request_mode, phone_countries,
        phone_max_numbers, phone_max_call_minutes, phone_daily_minutes_per_bot, phone_daily_calls_per_bot,
        phone_twilio, phone_twilio_account_sid, phone_twilio_connection_id, phone_default_provider,
        waha_url, waha_connection_id
      ) VALUES (
        w.id,
        CASE WHEN h_transcribe OR s.transcribe_provider IN ('off', 'local') THEN s.transcribe_provider ELSE 'local' END,
        CASE WHEN h_transcribe AND s.transcribe_provider <> 'local' THEN s.transcribe_model ELSE '' END,
        s.transcribe_language,
        CASE WHEN h_transcribe THEN s.transcribe_base_url ELSE '' END,
        CASE WHEN h_transcribe THEN s.transcribe_connection_id END,
        CASE WHEN h_speech OR s.speech_provider IN ('off', 'browser', 'local') THEN s.speech_provider ELSE 'browser' END,
        CASE WHEN h_speech THEN s.speech_base_url ELSE '' END,
        CASE WHEN h_speech AND s.speech_provider <> 'local' THEN s.speech_model ELSE '' END,
        CASE WHEN h_speech OR s.speech_provider IN ('browser', 'local') THEN s.speech_voice ELSE '' END,
        s.speech_language,
        CASE WHEN h_speech THEN s.speech_connection_id END,
        CASE WHEN h_mail THEN s.mail_provider ELSE 'off' END,
        CASE WHEN h_mail THEN s.mail_domain ELSE '' END,
        CASE WHEN h_mail THEN s.mail_connection_id END,
        CASE WHEN h_mail THEN s.mail_cursor END,
        CASE WHEN h_phone THEN s.phone_provider ELSE 'off' END,
        CASE WHEN h_phone THEN s.phone_connection_id END,
        CASE WHEN h_phone THEN s.phone_public_key ELSE '' END,
        CASE WHEN h_phone THEN s.phone_application_id ELSE '' END,
        s.phone_request_mode, s.phone_countries,
        s.phone_max_numbers, s.phone_max_call_minutes, s.phone_daily_minutes_per_bot, s.phone_daily_calls_per_bot,
        CASE WHEN h_twilio THEN s.phone_twilio ELSE 'off' END,
        CASE WHEN h_twilio THEN s.phone_twilio_account_sid ELSE '' END,
        CASE WHEN h_twilio THEN s.phone_twilio_connection_id END,
        s.phone_default_provider,
        CASE WHEN h_waha THEN coalesce(nullif(waha, ''), 'http://127.0.0.1:3010') ELSE '' END,
        CASE WHEN h_waha THEN s.waha_connection_id END
      );
    ELSIF w.id = first THEN
      INSERT INTO zetta.workspace_services (workspace_id, waha_url) VALUES (w.id, waha);
    END IF;
  END LOOP;
  PERFORM set_config('app.workspace_id', was, true);
END $$;
--> statement-breakpoint
ALTER TABLE "zetta"."workspace_services" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "zetta"."workspace_services" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "workspace_wall" ON "zetta"."workspace_services" USING ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end)) WITH CHECK ("workspace_id" = (case when current_setting('app.workspace_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then current_setting('app.workspace_id', true)::uuid end));
--> statement-breakpoint
-- Read by work that routes or guards across workspaces (`tenant.scan`): no workspace may type another's WhatsApp server as its own.
CREATE POLICY "workspace_scan" ON "zetta"."workspace_services" FOR SELECT USING (current_setting('app.workspace_id', true) = '*');

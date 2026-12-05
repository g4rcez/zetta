import { sql } from "drizzle-orm";
import { check, integer, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { DEFAULT_MAIL_PROVIDER, MAIL_LIMITS, MAIL_PROVIDERS } from "@zetta/core/mail-provision";
import {
  DEFAULT_PHONE_SETTINGS,
  DEFAULT_PHONE_TWILIO_SETTINGS,
  PHONE_LIMITS,
  PHONE_PROVIDER_IDS,
  PHONE_PROVIDERS,
  PHONE_REQUEST_MODES,
  PHONE_TWILIO_SWITCHES,
} from "@zetta/core/phone";
import {
  DEFAULT_SPEECH_PROVIDER,
  SPEECH_LIMITS,
  SPEECH_PROVIDERS,
  TRANSCRIBE_PROVIDERS,
} from "@zetta/core/speech";
import { WAHA_URL_MAX } from "@zetta/core/waha";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

/**
 * The voice, mail, WhatsApp and phone settings of one workspace: each brings its own accounts (docs/decisions/workspaces.md). One row,
 * a missing one means the defaults. The keys themselves are sealed connections of the same workspace; the `*ConnectionId` columns record
 * which ones (no foreign key, the API never returns them). What belongs to the whole server stays in `installation_settings`, whose
 * columns of the same names are no longer read.
 */
export const workspaceServices = zetta.table(
  "workspace_services",
  {
    workspaceId: inWorkspace().primaryKey(),
    /** Speech to text. `local` is the server's own model; which one is `installation_settings.transcribeModel`. */
    transcribeProvider: text("transcribe_provider", { enum: TRANSCRIBE_PROVIDERS })
      .default("local")
      .notNull(),
    transcribeModel: text("transcribe_model").default("").notNull(),
    transcribeLanguage: text("transcribe_language").default("").notNull(),
    transcribeBaseUrl: text("transcribe_base_url").default("").notNull(),
    transcribeConnectionId: uuid("transcribe_connection_id"),
    /** Text to speech. As above, the model of `local` is the server's. */
    speechProvider: text("speech_provider", { enum: SPEECH_PROVIDERS })
      .default(DEFAULT_SPEECH_PROVIDER)
      .notNull(),
    speechBaseUrl: text("speech_base_url").default("").notNull(),
    speechModel: text("speech_model").default("").notNull(),
    speechVoice: text("speech_voice").default("").notNull(),
    speechLanguage: text("speech_language").default("").notNull(),
    speechConnectionId: uuid("speech_connection_id"),
    /** Bot e-mail addresses. `mailCursor` is the newest received mail the poller has stored. */
    mailProvider: text("mail_provider", { enum: MAIL_PROVIDERS })
      .default(DEFAULT_MAIL_PROVIDER)
      .notNull(),
    mailDomain: text("mail_domain").default("").notNull(),
    mailConnectionId: uuid("mail_connection_id"),
    mailCursor: text("mail_cursor"),
    /** Phone numbers for bots (Telnyx). The public address of the server is `installation_settings.phonePublicUrl`. */
    phoneProvider: text("phone_provider", { enum: PHONE_PROVIDERS })
      .default(DEFAULT_PHONE_SETTINGS.phoneProvider)
      .notNull(),
    phoneConnectionId: uuid("phone_connection_id"),
    phonePublicKey: text("phone_public_key").default("").notNull(),
    phoneApplicationId: text("phone_application_id").default("").notNull(),
    phoneRequestMode: text("phone_request_mode", { enum: PHONE_REQUEST_MODES })
      .default(DEFAULT_PHONE_SETTINGS.phoneRequestMode)
      .notNull(),
    phoneCountries: text("phone_countries").default("").notNull(),
    phoneMaxNumbers: integer("phone_max_numbers")
      .default(DEFAULT_PHONE_SETTINGS.phoneMaxNumbers)
      .notNull(),
    phoneMaxCallMinutes: integer("phone_max_call_minutes")
      .default(DEFAULT_PHONE_SETTINGS.phoneMaxCallMinutes)
      .notNull(),
    phoneDailyMinutesPerBot: integer("phone_daily_minutes_per_bot")
      .default(DEFAULT_PHONE_SETTINGS.phoneDailyMinutesPerBot)
      .notNull(),
    phoneDailyCallsPerBot: integer("phone_daily_calls_per_bot")
      .default(DEFAULT_PHONE_SETTINGS.phoneDailyCallsPerBot)
      .notNull(),
    phoneTwilio: text("phone_twilio", { enum: PHONE_TWILIO_SWITCHES })
      .default(DEFAULT_PHONE_TWILIO_SETTINGS.phoneTwilio)
      .notNull(),
    phoneTwilioAccountSid: text("phone_twilio_account_sid").default("").notNull(),
    phoneTwilioConnectionId: uuid("phone_twilio_connection_id"),
    phoneDefaultProvider: text("phone_default_provider", { enum: PHONE_PROVIDER_IDS })
      .default(DEFAULT_PHONE_TWILIO_SETTINGS.phoneDefaultProvider)
      .notNull(),
    /** The WhatsApp server (WAHA) the workspace's people share, and its sealed key. An empty address: none. */
    wahaUrl: text("waha_url").default("").notNull(),
    wahaConnectionId: uuid("waha_connection_id"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // One account in one workspace. A unique index is held across workspaces, whatever the wall shows each of them.
    uniqueIndex("workspace_services_mail_domain_key")
      .on(sql`lower(${t.mailDomain})`)
      .where(sql`${t.mailDomain} <> ''`),
    uniqueIndex("workspace_services_phone_application_key")
      .on(t.phoneApplicationId)
      .where(sql`${t.phoneApplicationId} <> ''`),
    uniqueIndex("workspace_services_phone_twilio_account_key")
      .on(t.phoneTwilioAccountSid)
      .where(sql`${t.phoneTwilioAccountSid} <> ''`),
    check(
      "workspace_services_speech_check",
      sql`length(${t.speechBaseUrl}) <= ${sql.raw(String(SPEECH_LIMITS.baseUrl))} and length(${t.speechModel}) <= ${sql.raw(String(SPEECH_LIMITS.model))} and length(${t.speechVoice}) <= ${sql.raw(String(SPEECH_LIMITS.voice))} and length(${t.speechLanguage}) <= ${sql.raw(String(SPEECH_LIMITS.language))}`,
    ),
    check(
      "workspace_services_mail_check",
      sql`${t.mailProvider} in ('off', 'resend') and length(${t.mailDomain}) <= ${sql.raw(String(MAIL_LIMITS.domain))} and (${t.mailCursor} is null or length(${t.mailCursor}) <= ${sql.raw(String(MAIL_LIMITS.cursor))})`,
    ),
    check(
      "workspace_services_phone_check",
      sql`${t.phoneProvider} in ('off', 'telnyx') and ${t.phoneRequestMode} in ('off', 'owner_request', 'operator_approval') and length(${t.phonePublicKey}) <= ${sql.raw(String(PHONE_LIMITS.publicKey))} and length(${t.phoneApplicationId}) <= ${sql.raw(String(PHONE_LIMITS.applicationId))} and length(${t.phoneCountries}) <= ${sql.raw(String(PHONE_LIMITS.countries))}`,
    ),
    check(
      "workspace_services_phone_twilio_check",
      sql`${t.phoneTwilio} in ('off', 'on') and ${t.phoneDefaultProvider} in ('telnyx', 'twilio') and length(${t.phoneTwilioAccountSid}) <= ${sql.raw(String(PHONE_LIMITS.accountSid))}`,
    ),
    check(
      "workspace_services_phone_limits_check",
      sql`${t.phoneMaxNumbers} between ${sql.raw(String(PHONE_LIMITS.maxNumbers.min))} and ${sql.raw(String(PHONE_LIMITS.maxNumbers.max))} and ${t.phoneMaxCallMinutes} between ${sql.raw(String(PHONE_LIMITS.maxCallMinutes.min))} and ${sql.raw(String(PHONE_LIMITS.maxCallMinutes.max))} and ${t.phoneDailyMinutesPerBot} between ${sql.raw(String(PHONE_LIMITS.dailyMinutesPerBot.min))} and ${sql.raw(String(PHONE_LIMITS.dailyMinutesPerBot.max))} and ${t.phoneDailyCallsPerBot} between ${sql.raw(String(PHONE_LIMITS.dailyCallsPerBot.min))} and ${sql.raw(String(PHONE_LIMITS.dailyCallsPerBot.max))}`,
    ),
    check(
      "workspace_services_waha_check",
      sql`length(${t.wahaUrl}) <= ${sql.raw(String(WAHA_URL_MAX))}`,
    ),
  ],
);

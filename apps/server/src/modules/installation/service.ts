import type { Database } from "@zetta/db";
import { eq, getTableColumns } from "@zetta/db/query";
import { layaModelFor, normalizeLayaLanguages, type LayaModel } from "@zetta/core/laya-languages";
import { installationSettings } from "@zetta/db/schema/installation";
import { workspaceServices } from "@zetta/db/schema/workspace-services";
import { DEFAULT_WAHA_URL, WAHA_URL_MAX } from "@zetta/core/waha";
import { inOperatorWorkspace } from "../workspaces/each";
import {
  DEFAULT_MAIL_SETTINGS,
  mailSettingsIssue,
  normalizeMailDomain,
  type MailSettings,
} from "@zetta/core/mail-provision";
import {
  DEFAULT_PHONE_SETTINGS,
  DEFAULT_PHONE_TWILIO_SETTINGS,
  isCountryCode,
  normalizeCountries,
  normalizePublicUrl,
  phoneSettingsIssue,
  type PhoneAllSettings,
} from "@zetta/core/phone";
import {
  DEFAULT_SPEECH_SETTINGS,
  normalizeSpeechSettings,
  speechSettingsIssue,
  type SpeechSettings,
  type TranscribeProvider,
} from "@zetta/core/speech";

export type NetworkMode = "local" | "network";
type InstallationCore = SpeechSettings & {
  networkMode: NetworkMode;
  publicUrl: string | null;
  onboarding: "pending" | "done";
  /** Builtin Laya decision model (plugin). */
  laya: "on" | "off";
  /** BCP-47 tags the Laya model must understand. "en" is always first. */
  layaLanguages: string[];
  /** Speech to text (modules/transcribe): the server's own model or a provider; the key is a sealed connection, never here. */
  transcribeProvider: TranscribeProvider;
  transcribeModel: string;
  transcribeLanguage: string;
  transcribeBaseUrl: string;
  transcribeConnectionId: string | null;
  /** Speech out (`SpeechSettings`, spread above): the provider and its texts. Its key is a sealed connection of provider `speech`. */
  speechConnectionId: string | null;
  /** Bot e-mail addresses (`MailSettings` in @zetta/core/mail-provision): the provider and the domain. Its key is a sealed connection of provider `mailprovider`; the cursor is the poller's own. */
  mailProvider: MailSettings["mailProvider"];
  mailDomain: string;
  mailConnectionId: string | null;
  mailCursor: string | null;
  /** Phone numbers for bots (`PhoneSettings` in @zetta/core/phone, spread above). The provider's key is a sealed connection of provider `phone`; its id is here and never leaves the server. */
  phoneConnectionId: string | null;
  /** The sealed Auth Token of the Twilio account (provider `phonetwilio`); the Telnyx key is `phoneConnectionId`. Never leaves the server. */
  phoneTwilioConnectionId: string | null;
  /** The WhatsApp server the workspace's people share (empty: none) and its sealed key (provider `waha`), which never leaves the server. */
  wahaUrl: string;
  wahaConnectionId: string | null;
  /** Mobile push: the public VAPID key (public by design) and the sealed connection that holds the private one. Null until generated. */
  pushPublicKey: string | null;
  pushConnectionId: string | null;
  /** Whether the server checks once a day if a newer version is published (modules/updates). `off` sends nothing anywhere. */
  updateCheck: "on" | "off";
};
/**
 * What a feature reads: the server's own settings and those of the workspace the work runs for, each workspace bringing its own accounts
 * (docs/decisions/workspaces.md). The server's are the fields of `SERVER_FIELDS`; every other field is the workspace's.
 */
export type InstallationSettings = InstallationCore & PhoneAllSettings;
export type InstallationPatch = Partial<InstallationSettings>;
/** The ids of the sealed connections that hold the installation's keys. No API returns them. */
export const SEALED_KEY_FIELDS = [
  "transcribeConnectionId",
  "speechConnectionId",
  "pushConnectionId",
  "mailConnectionId",
  "phoneConnectionId",
  "phoneTwilioConnectionId",
  "wahaConnectionId",
] as const;
/** What the API returns: the saved settings plus the model they select. The ids of the keys' connections never leave the server. */
export type InstallationView = Omit<InstallationSettings, (typeof SEALED_KEY_FIELDS)[number]> & {
  layaModel: LayaModel;
};
export const withLayaModel = (s: InstallationSettings): InstallationView => {
  const view: Record<string, unknown> = { ...s, layaModel: layaModelFor(s.layaLanguages) };
  for (const field of SEALED_KEY_FIELDS) delete view[field];
  // The poller's place in the provider's list is nobody's business but the poller's.
  delete view.mailCursor;
  return view as InstallationView;
};

const DEFAULTS: InstallationSettings = {
  networkMode: "local",
  publicUrl: null,
  onboarding: "pending",
  laya: "on",
  layaLanguages: ["en"],
  transcribeProvider: "local",
  transcribeModel: "",
  transcribeLanguage: "",
  transcribeBaseUrl: "",
  transcribeConnectionId: null,
  ...DEFAULT_SPEECH_SETTINGS,
  speechConnectionId: null,
  ...DEFAULT_MAIL_SETTINGS,
  mailConnectionId: null,
  mailCursor: null,
  ...DEFAULT_PHONE_SETTINGS,
  ...DEFAULT_PHONE_TWILIO_SETTINGS,
  phoneConnectionId: null,
  phoneTwilioConnectionId: null,
  wahaUrl: "",
  wahaConnectionId: null,
  pushPublicKey: null,
  pushConnectionId: null,
  updateCheck: "on",
};

export class InvalidInstallationError extends Error {}

/** The fields that are the whole server's, kept in `installation_settings`. `phonePublicUrl` is where providers reach this server. */
export const SERVER_FIELDS = [
  "networkMode",
  "publicUrl",
  "onboarding",
  "laya",
  "layaLanguages",
  "pushPublicKey",
  "pushConnectionId",
  "updateCheck",
  "phonePublicUrl",
] as const satisfies readonly (keyof InstallationSettings)[];
type ServerField = (typeof SERVER_FIELDS)[number];
type ServerSettings = Pick<InstallationSettings, ServerField>;
type WorkspaceField = Exclude<keyof InstallationSettings, ServerField>;
/** Every other field: a column of `workspace_services`. */
export const WORKSPACE_FIELDS = Object.keys(getTableColumns(workspaceServices)).filter(
  (f) => f !== "workspaceId" && f !== "updatedAt",
) as WorkspaceField[];

const pick = <K extends keyof InstallationSettings>(
  from: InstallationSettings,
  fields: readonly K[],
) => Object.fromEntries(fields.map((f) => [f, from[f]])) as Pick<InstallationSettings, K>;

/** One account in one workspace: what to say when the database refuses a second (the unique indexes of `workspace_services`). */
const TAKEN: Record<string, string> = {
  workspace_services_mail_domain_key: "That mail domain is already set up in another workspace.",
  workspace_services_phone_application_key:
    "That Telnyx application is already set up in another workspace.",
  workspace_services_phone_twilio_account_key:
    "That Twilio account is already set up in another workspace.",
};
const takenBy = (error: unknown): string | undefined => {
  for (let e = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const name = (e as { constraint?: string }).constraint;
    if (name && TAKEN[name]) return TAKEN[name];
  }
  return undefined;
};

const wahaUrlIssue = (url: string) => {
  if (!url) return null;
  if (url.length > WAHA_URL_MAX) return "The WhatsApp server address is too long.";
  try {
    const u = new URL(url);
    if ((u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password)
      return null;
  } catch {
    // not an address
  }
  return "Give the WhatsApp server address as http:// or https://, without a user name or password.";
};

const fromRow = (row: typeof installationSettings.$inferSelect): ServerSettings => ({
  networkMode: row.networkMode,
  publicUrl: row.publicUrl,
  onboarding: row.onboarding,
  laya: row.laya,
  layaLanguages: normalizeLayaLanguages(row.layaLanguages),
  pushPublicKey: row.pushPublicKey,
  pushConnectionId: row.pushConnectionId,
  updateCheck: row.updateCheck,
  phonePublicUrl: row.phonePublicUrl,
});

/** `onChange` runs after a saved update, so a running feature (Laya) follows the new setting without a restart. */
export function createInstallationService(
  db: Pick<Database, "select" | "insert" | "transaction">,
  onChange?: (settings: InstallationSettings) => void,
) {
  /** The server's row, with which local models it runs: those are one choice for every workspace, one model being in memory at a time. */
  async function server() {
    const [row] = await db
      .select()
      .from(installationSettings)
      .where(eq(installationSettings.id, 1))
      .limit(1);
    return {
      settings: row ? fromRow(row) : (pick(DEFAULTS, SERVER_FIELDS) as ServerSettings),
      localModels: {
        transcribe: row?.transcribeModel ?? "",
        speech: row?.speechModel ?? "",
      },
    };
  }
  /** The row of the workspace the work runs for (the wall shows no other), or the defaults. */
  async function own(): Promise<Pick<InstallationSettings, WorkspaceField>> {
    const [row] = await db.select().from(workspaceServices).limit(1);
    if (row) return pick(row as unknown as InstallationSettings, WORKSPACE_FIELDS);
    // The first workspace is whoever set the server up: its people had the WhatsApp server Zetta starts next to itself.
    return {
      ...pick(DEFAULTS, WORKSPACE_FIELDS),
      wahaUrl: (await inOperatorWorkspace(db)) ? DEFAULT_WAHA_URL : "",
    };
  }
  async function load(): Promise<InstallationSettings> {
    const [{ settings, localModels }, mine] = await Promise.all([server(), own()]);
    const all = { ...settings, ...mine } as InstallationSettings;
    if (all.transcribeProvider === "local") all.transcribeModel = localModels.transcribe;
    if (all.speechProvider === "local") all.speechModel = localModels.speech;
    return all;
  }
  return {
    load,
    async update(patch: InstallationPatch): Promise<InstallationSettings> {
      const before = await load();
      const next = { ...before, ...patch };
      next.layaLanguages = normalizeLayaLanguages(next.layaLanguages);
      // A provider that needs an address cannot be chosen without one; the address of a provider that does not use it is dropped.
      if (next.transcribeProvider === "compatible") {
        if (!next.transcribeBaseUrl)
          throw new InvalidInstallationError("A custom speech-to-text provider needs its address.");
      } else next.transcribeBaseUrl = "";
      // Speech out: the same rule (the address of a provider that takes none is dropped), and every text must fit its limit.
      const speech = normalizeSpeechSettings(next);
      const speechIssue = speechSettingsIssue(speech);
      if (speechIssue) throw new InvalidInstallationError(speechIssue);
      next.speechBaseUrl = speech.speechBaseUrl;
      // Bot addresses: the domain is stored as a plain lower case name, and a provider needs one. The poller's place restarts when the
      // provider or domain changes (the old place belongs to another account).
      next.mailDomain = normalizeMailDomain(next.mailDomain);
      const mailIssue = mailSettingsIssue(next);
      if (mailIssue) throw new InvalidInstallationError(mailIssue);
      if (before.mailProvider !== next.mailProvider || before.mailDomain !== next.mailDomain)
        if (patch.mailCursor === undefined) next.mailCursor = null;
      // Phone numbers: countries as upper case codes, the public address as an https origin, and a provider needs its pieces.
      // A word that is not a two-letter code is refused, not dropped: "brazil" must not quietly become "no countries".
      if (next.phoneCountries.split(/[\s,;]+/).some((c) => c && !isCountryCode(c.toUpperCase())))
        throw new InvalidInstallationError(
          "Give countries as two-letter codes, for example BR, US.",
        );
      next.phoneCountries = normalizeCountries(next.phoneCountries);
      next.phonePublicKey = next.phonePublicKey.trim();
      next.phoneApplicationId = next.phoneApplicationId.trim();
      next.phoneTwilioAccountSid = next.phoneTwilioAccountSid.trim();
      if (next.phonePublicUrl) {
        const origin = normalizePublicUrl(next.phonePublicUrl);
        if (origin) next.phonePublicUrl = origin;
      }
      const phoneIssue = phoneSettingsIssue(next);
      if (phoneIssue) throw new InvalidInstallationError(phoneIssue);
      next.wahaUrl = next.wahaUrl.trim().replace(/\/+$/, "");
      const wahaIssue = wahaUrlIssue(next.wahaUrl);
      if (wahaIssue) throw new InvalidInstallationError(wahaIssue);
      if (next.networkMode === "local") next.publicUrl = null;
      else if (!next.publicUrl || new URL(next.publicUrl).protocol !== "https:") {
        throw new InvalidInstallationError("Network mode needs an https public URL.");
      } else next.publicUrl = new URL(next.publicUrl).origin;

      const touched = new Set(Object.keys(patch));
      const localModel = {
        ...(touched.has("transcribeModel") && next.transcribeProvider === "local"
          ? { transcribeModel: next.transcribeModel }
          : {}),
        ...(touched.has("speechModel") && next.speechProvider === "local"
          ? { speechModel: next.speechModel }
          : {}),
      };
      const serverTouched =
        SERVER_FIELDS.some((f) => touched.has(f)) || Object.keys(localModel).length > 0;
      const ownTouched = WORKSPACE_FIELDS.some((f) => touched.has(f));
      try {
        // Each part to its table: a workspace's save never writes what is the server's, nor the other way round.
        await db.transaction(async (tx) => {
          if (serverTouched) {
            const values = {
              ...pick(next, SERVER_FIELDS),
              ...localModel,
              updatedAt: new Date(),
            };
            await tx
              .insert(installationSettings)
              .values({ id: 1, ...values })
              .onConflictDoUpdate({ target: installationSettings.id, set: values });
          }
          if (ownTouched) {
            const values = {
              ...pick(next, WORKSPACE_FIELDS),
              // The local model is the server's, not kept here.
              ...(next.transcribeProvider === "local" ? { transcribeModel: "" } : {}),
              ...(next.speechProvider === "local" ? { speechModel: "" } : {}),
              updatedAt: new Date(),
            };
            await tx
              .insert(workspaceServices)
              .values(values)
              .onConflictDoUpdate({ target: workspaceServices.workspaceId, set: values });
          }
        });
      } catch (error) {
        const taken = takenBy(error);
        if (taken) throw new InvalidInstallationError(taken);
        throw error;
      }
      const saved = await load();
      onChange?.(saved);
      return saved;
    },
  };
}
export type InstallationService = ReturnType<typeof createInstallationService>;

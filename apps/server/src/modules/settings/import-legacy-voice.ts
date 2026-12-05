// Upgrade path for the voice and WhatsApp variables that were removed because the database already holds the value. Like `import-env.ts`
// it runs at every start with the environment handed to it, writes only while nobody has chosen, and says in one line which variable to
// remove. The value of a variable is never logged. Secrets are not here: they are never read.
//
// Which local model runs is the server's. The rest belongs to a workspace: on an install of one's own it goes to the first one, and an
// app that serves many (`ZETTA_MODE=app`) ignores it, as no one workspace is meant.
import { tenant, type Database } from "@zetta/db";
import { asc } from "@zetta/db/query";
import { workspace } from "@zetta/db/schema/workspaces";
import { LEGACY_VOICE_ENV as VAR } from "@zetta/core/settings";
import { DEFAULT_WAHA_URL } from "@zetta/core/waha";
import { createInstallationService, type InstallationPatch } from "../installation/service";
import { localModelOf, languageCode } from "../transcribe/transcriber";
import { localSpeechModelOf } from "../speech/local";

export type LegacyVoiceImport = { column: string; env: string }[];

const isOff = (v: string | undefined) => v?.trim().toLowerCase() === "off";

export async function importLegacyVoiceSettings({
  db,
  env,
  log = (m) => console.info(m),
  warn = (m) => console.warn(m),
}: {
  db: Pick<Database, "select" | "insert" | "transaction">;
  env: Record<string, string | undefined>;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}): Promise<LegacyVoiceImport> {
  const done: LegacyVoiceImport = [];
  if (!Object.values(VAR).some((name) => env[name]?.trim())) return done;
  const app = env.ZETTA_MODE?.trim() === "app";
  const installation = createInstallationService(db);

  async function importNow() {
    const now = await installation.load();
    const patch: InstallationPatch = {};
    const take = <K extends keyof InstallationPatch>(
      column: K,
      value: InstallationPatch[K],
      name: string,
    ) => {
      patch[column] = value;
      done.push({ column, env: name });
    };
    // Which local model runs: kept while nobody chose one and the voice is the server's own (a provider's own model name must never
    // receive a Whisper or Kokoro repository).
    const model = localModelOf(env[VAR.transcribeModel]?.trim());
    if (now.transcribeProvider === "local" && !now.transcribeModel && model)
      take("transcribeModel", model, VAR.transcribeModel);
    const speech = localSpeechModelOf(env[VAR.speechModel]?.trim());
    if (now.speechProvider === "local" && !now.speechModel && speech)
      take("speechModel", speech, VAR.speechModel);
    if (app) {
      for (const name of [VAR.transcribe, VAR.speechLocal, VAR.transcribeLanguage, VAR.wahaUrl])
        if (env[name]?.trim())
          warn(`${name} is ignored: each workspace sets its own in Studio. Remove the variable.`);
    } else {
      // ZETTA_TRANSCRIBE=off, and ZETTA_SPEECH_LOCAL=off which switched the local voice off.
      if (isOff(env[VAR.transcribe]) && now.transcribeProvider === "local")
        take("transcribeProvider", "off", VAR.transcribe);
      if (isOff(env[VAR.speechLocal]) && now.speechProvider === "local")
        take("speechProvider", "off", VAR.speechLocal);
      const language = languageCode(env[VAR.transcribeLanguage]);
      if (now.transcribeProvider === "local" && !now.transcribeLanguage && language)
        take("transcribeLanguage", language, VAR.transcribeLanguage);
      const waha = env[VAR.wahaUrl]?.trim();
      if (waha && (!now.wahaUrl || now.wahaUrl === DEFAULT_WAHA_URL) && waha !== now.wahaUrl)
        take("wahaUrl", waha, VAR.wahaUrl);
    }
    if (!done.length) return;
    await installation.update(patch);
    for (const { column, env: name } of done)
      log(
        `installation setting ${column} imported from ${name}; it now lives in the database: remove the variable`,
      );
  }

  try {
    const [first] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .orderBy(asc(workspace.createdAt), asc(workspace.id))
      .limit(1);
    await (app || !first ? importNow() : tenant.run(first.id, importNow));
  } catch (error) {
    done.length = 0;
    warn(
      `voice settings import skipped: ${error instanceof Error ? error.message : "the database refused"}`,
    );
  }
  return done;
}

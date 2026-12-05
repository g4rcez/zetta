import { useQuery } from "@tanstack/react-query";
import {
  speechIsLocal,
  speechIsRemote,
  speechNeedsAddress,
  type SpeechProvider,
} from "@zetta/core/speech";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { Button, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { identityQueries } from "../identity/identity-queries";
import {
  installationApi,
  installationQueries,
  type Installation,
  type SpeechSettingsPatch,
  type SpeechTest,
} from "../onboarding/installation-api";
import { isRootIdentity, isWorkspaceAdmin } from "@/lib/identity-client";

const providerOptions = (): { value: SpeechProvider; label: string }[] => [
  { value: "browser", label: t("studio:speech.provider.browser") },
  { value: "local", label: t("studio:speech.provider.local") },
  // Not translated: brand names.
  { value: "openai", label: "OpenAI" },
  { value: "elevenlabs", label: "ElevenLabs" },
  { value: "compatible", label: t("studio:speech.provider.compatible") },
  { value: "off", label: t("studio:speech.provider.off") },
];
/** Who reads aloud, as a member is told. */
const READ_BY_KEY = {
  off: "studio:speech.readBy.off",
  browser: "studio:speech.readBy.browser",
  local: "studio:speech.readBy.local",
  openai: "studio:speech.readBy.openai",
  elevenlabs: "studio:speech.readBy.elevenlabs",
  compatible: "studio:speech.readBy.compatible",
} as const satisfies Record<SpeechProvider, string>;
const KEY_NOTE = {
  none: "studio:key.none",
  set: "studio:key.set",
  unavailable: "studio:key.unavailable",
} as const satisfies Record<NonNullable<Installation["speechKey"]>, string>;
const DEFAULT_MODEL: Partial<Record<SpeechProvider, string>> = {
  openai: "gpt-4o-mini-tts",
  elevenlabs: "eleven_flash_v2_5",
  compatible: "tts-1",
};
const modelHint = (provider: SpeechProvider) => {
  if (provider === "local")
    return t("studio:speech.localModel", { model: "onnx-community/Kokoro-82M-v1.0-ONNX" });
  const model = DEFAULT_MODEL[provider];
  return model ? t("studio:speech.modelDefault", { model }) : undefined;
};
const voiceHint = (provider: SpeechProvider) =>
  provider === "local"
    ? t("studio:speech.localVoice")
    : provider === "elevenlabs"
      ? t("studio:speech.elevenlabsVoice")
      : provider === "openai" || provider === "compatible"
        ? t("studio:speech.modelDefault", { model: "alloy" })
        : undefined;

/**
 * Where the text goes for a choice: the words the page puts next to it, so nobody turns it on by surprise. A bot's reply is sent to the
 * provider only when somebody presses Listen or starts a voice conversation.
 */
export function speechDestinationOf(provider: SpeechProvider, baseUrl: string) {
  if (!speechIsRemote(provider)) return undefined;
  if (provider === "openai") return "api.openai.com";
  if (provider === "elevenlabs") return "api.elevenlabs.io";
  try {
    return new URL(baseUrl).host || t("studio:speech.thatAddress");
  } catch {
    return t("studio:speech.thatAddress");
  }
}

export type SpeechDraft = {
  provider: SpeechProvider;
  model: string;
  voice: string;
  language: string;
  baseUrl: string;
};
// A server older than this page sends none of the fields: they read as the defaults, never as a crash.
export const speechDraftOf = (s: Installation): SpeechDraft => ({
  provider: s.speechProvider ?? "browser",
  model: s.speechModel ?? "",
  voice: s.speechVoice ?? "",
  language: s.speechLanguage ?? "",
  baseUrl: s.speechBaseUrl ?? "",
});
const sameDraft = (a: SpeechDraft, b: SpeechDraft) =>
  a.provider === b.provider &&
  a.model.trim() === b.model.trim() &&
  a.voice.trim() === b.voice.trim() &&
  a.language.trim() === b.language.trim() &&
  (speechNeedsAddress(a.provider) ? a.baseUrl.trim() === b.baseUrl.trim() : true);

function Note({ children, role }: { children: ReactNode; role?: "status" | "alert" | "note" }) {
  return (
    <p role={role} className="text-xs text-pretty text-muted-foreground">
      {children}
    </p>
  );
}

/**
 * Text to speech of the whole installation: the browser's own voice, or a provider that turns text into audio (OpenAI, ElevenLabs, or any
 * address that works like OpenAI's). Same design as speech to text: the administrator chooses, the key is write-only (sealed in the
 * browser, stored encrypted, never shown again), and a Test speaks one sentence.
 */
export function SpeechForm({
  saved,
  admin,
  localModel = "own",
  onSave,
  onSaveKey,
  onRemoveKey,
  onTest,
}: {
  saved: Installation;
  admin: boolean;
  /** `server`: which local model runs is decided by whoever runs the server, so there is nothing to type for it. */
  localModel?: "own" | "server";
  onSave: (patch: SpeechSettingsPatch) => Promise<void>;
  onSaveKey: (secret: string) => Promise<void>;
  onRemoveKey: () => Promise<void>;
  onTest: () => Promise<SpeechTest>;
}) {
  const { t } = useTranslation(["studio", "common"]);
  const [draft, setDraft] = useState<SpeechDraft>(speechDraftOf(saved));
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "key" | "test" | undefined>();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string }>();
  // The draft follows what is saved when that changes (first load, a save).
  useEffect(() => setDraft(speechDraftOf(saved)), [saved]);
  const set = (patch: Partial<SpeechDraft>) => {
    setMessage(undefined);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const current = speechDraftOf(saved);
  const dirty = !sameDraft(draft, current);
  const remote = speechIsRemote(draft.provider);
  const hasVoice = remote || speechIsLocal(draft.provider);
  const keyState = saved.speechKey ?? "none";
  const destination = speechDestinationOf(draft.provider, draft.baseUrl);
  const needsAddress = speechNeedsAddress(draft.provider) && !draft.baseUrl.trim();

  async function run<T>(
    what: "save" | "key" | "test",
    work: () => Promise<T>,
    done?: (r: T) => string | { kind: "ok" | "error"; text: string },
  ) {
    setBusy(what);
    setMessage(undefined);
    try {
      const r = await work();
      if (done) {
        const said = done(r);
        setMessage(typeof said === "string" ? { kind: "ok", text: said } : said);
      }
    } catch (e) {
      setMessage({ kind: "error", text: errorMessage(e) });
    } finally {
      setBusy(undefined);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(
      "save",
      () =>
        onSave({
          speechProvider: draft.provider,
          speechModel: hasVoice ? draft.model.trim() : "",
          speechVoice: hasVoice ? draft.voice.trim() : "",
          speechLanguage: draft.language.trim(),
          speechBaseUrl: speechNeedsAddress(draft.provider) ? draft.baseUrl.trim() : "",
        }),
      () => t("form.saved"),
    );
  }
  function saveKey() {
    const value = secret;
    // The field is cleared at once: the page never keeps a key it sent.
    setSecret("");
    void run(
      "key",
      () => onSaveKey(value),
      () => t("key.saved"),
    );
  }

  if (!admin)
    return (
      <section className="space-y-1" aria-label={t("speech.title")}>
        <h3 className="text-sm font-medium">{t("speech.title")}</h3>
        <Note>
          {t(READ_BY_KEY[current.provider], {
            destination: speechDestinationOf(current.provider, current.baseUrl) ?? "",
          })}{" "}
          {t("askAdmin")}
        </Note>
      </section>
    );

  return (
    <form onSubmit={submit} className="space-y-4" aria-label={t("speech.title")}>
      <h3 className="text-sm font-medium">{t("speech.title")}</h3>
      <Select
        title={t("speech.who")}
        name="speechProvider"
        required={false}
        value={draft.provider}
        options={providerOptions()}
        // A model name belongs to one kind of provider (a Hugging Face repository here, `tts-1` there): it is cleared with the choice.
        onChange={(e) => set({ provider: e.target.value as SpeechProvider, model: "" })}
      />
      {destination ? (
        <Note role="note">{t("speech.sent", { destination })}</Note>
      ) : speechIsLocal(draft.provider) ? (
        <Note role="note">{t("speech.localNote")}</Note>
      ) : draft.provider === "browser" ? (
        <Note>{t("speech.browserNote")}</Note>
      ) : (
        <Note>{t("speech.offNote")}</Note>
      )}
      {speechNeedsAddress(draft.provider) && (
        <Input
          title={t("speech.address")}
          name="speechBaseUrl"
          inputMode="url"
          autoComplete="off"
          value={draft.baseUrl}
          // Not translated: a sample address.
          placeholder="https://tts.example.com/v1"
          onChange={(e) => set({ baseUrl: e.target.value })}
        />
      )}
      {speechIsLocal(draft.provider) && localModel === "server" && (
        <Note>{t("localModelServer")}</Note>
      )}
      {hasVoice && (!speechIsLocal(draft.provider) || localModel === "own") && (
        <Input
          title={t("speech.model")}
          name="speechModel"
          autoComplete="off"
          value={draft.model}
          placeholder={modelHint(draft.provider)}
          onChange={(e) => set({ model: e.target.value })}
        />
      )}
      {hasVoice && (
        <>
          <Input
            title={t("speech.voice")}
            name="speechVoice"
            autoComplete="off"
            value={draft.voice}
            placeholder={voiceHint(draft.provider)}
            onChange={(e) => set({ voice: e.target.value })}
          />
          <Note>{t("speech.voiceNote")}</Note>
        </>
      )}
      {draft.provider !== "off" && (
        <>
          <Input
            title={t("speech.language")}
            name="speechLanguage"
            autoComplete="off"
            value={draft.language}
            placeholder={t("speech.languagePlaceholder")}
            onChange={(e) => set({ language: e.target.value })}
          />
          <Note>{t("speech.languageHelp")}</Note>
        </>
      )}

      {remote && (
        <div className="space-y-2">
          <Input
            title={t("key.field")}
            name="speechKey"
            type="password"
            autoComplete="off"
            value={secret}
            // Not translated: the first letters of a key.
            placeholder={keyState === "set" ? t("key.isSet") : "sk-…"}
            onChange={(e) => setSecret(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy !== undefined || secret.length < 8}
              onClick={saveKey}
            >
              {t("key.save")}
            </Button>
            {keyState === "set" && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy !== undefined}
                onClick={() => void run("key", onRemoveKey, () => t("key.removed"))}
              >
                {t("key.remove")}
              </Button>
            )}
            <Note>{t(KEY_NOTE[keyState])}</Note>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
        {message && (
          <p
            role={message.kind === "error" ? "alert" : "status"}
            className={
              message.kind === "error"
                ? "mr-auto text-sm text-destructive"
                : "mr-auto text-sm text-muted-foreground"
            }
          >
            {message.text}
          </p>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy !== undefined || dirty}
          title={dirty ? t("form.testDirty") : t("speech.testTitle")}
          onClick={() =>
            void run("test", onTest, (r) =>
              r.ok
                ? { kind: "ok", text: r.message ?? t("speech.testOk") }
                : { kind: "error", text: r.message ?? t("form.notWorks") },
            )
          }
        >
          {busy === "test" ? t("form.testing") : t("form.test")}
        </Button>
        <Button type="submit" size="sm" disabled={busy !== undefined || !dirty || needsAddress}>
          {destination ? t("speech.saveTo", { destination }) : t("common:save")}
        </Button>
      </div>
    </form>
  );
}

/** The text-to-speech setting of this installation, for Studio. */
export function SpeechSettings() {
  const { data: saved } = useQuery(installationQueries.get());
  const { data: identity } = useQuery(identityQueries.status());
  const admin = isWorkspaceAdmin(identity);
  if (!saved) return null;
  return (
    <SpeechForm
      saved={saved}
      admin={admin}
      localModel={isRootIdentity(identity) ? "own" : "server"}
      onSave={async (patch) => void (await installationApi.patch(patch))}
      onSaveKey={async (secret) => void (await installationApi.saveSpeechKey(secret))}
      onRemoveKey={async () => void (await installationApi.removeSpeechKey())}
      onTest={() => installationApi.testSpeech()}
    />
  );
}

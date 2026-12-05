import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { Button, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { identityQueries } from "../identity/identity-queries";
import {
  installationApi,
  installationQueries,
  type Installation,
  type TranscribeProvider,
  type TranscribeSettingsPatch,
  type TranscribeTest,
} from "../onboarding/installation-api";
import { isRootIdentity, isWorkspaceAdmin } from "@/lib/identity-client";

const providerOptions = (): { value: TranscribeProvider; label: string }[] => [
  { value: "off", label: t("studio:transcribe.provider.off") },
  { value: "local", label: t("studio:transcribe.provider.local") },
  // Not translated: a brand name.
  { value: "openai", label: "OpenAI" },
  { value: "compatible", label: t("studio:transcribe.provider.compatible") },
];
/** Who turns recordings into text, as a member is told. */
const BY_KEY = {
  off: "studio:transcribe.memberOff",
  local: "studio:transcribe.by.local",
  openai: "studio:transcribe.by.openai",
  compatible: "studio:transcribe.by.compatible",
} as const satisfies Record<TranscribeProvider, string>;
const KEY_NOTE = {
  none: "studio:key.none",
  set: "studio:key.set",
  unavailable: "studio:key.unavailable",
} as const satisfies Record<Installation["transcribeKey"], string>;

/** Where recordings go for a choice: the words the page puts next to it, so nobody turns it on by surprise. */
export function destinationOf(provider: TranscribeProvider, baseUrl: string) {
  if (provider === "off" || provider === "local") return undefined;
  if (provider === "openai") return "api.openai.com";
  try {
    return new URL(baseUrl).host || t("studio:transcribe.thatAddress");
  } catch {
    return t("studio:transcribe.thatAddress");
  }
}

export type TranscribeDraft = {
  provider: TranscribeProvider;
  model: string;
  language: string;
  baseUrl: string;
};
// A server older than this page sends none of the fields: they read as the defaults, never as a crash.
export const draftOfSettings = (s: Installation): TranscribeDraft => ({
  provider: s.transcribeProvider ?? "local",
  model: s.transcribeModel ?? "",
  language: s.transcribeLanguage ?? "",
  baseUrl: s.transcribeBaseUrl ?? "",
});
const sameDraft = (a: TranscribeDraft, b: TranscribeDraft) =>
  a.provider === b.provider &&
  a.model.trim() === b.model.trim() &&
  a.language.trim() === b.language.trim() &&
  (a.provider === "compatible" ? a.baseUrl.trim() === b.baseUrl.trim() : true);

function Note({ children, role }: { children: ReactNode; role?: "status" | "alert" | "note" }) {
  return (
    <p role={role} className="text-xs text-pretty text-muted-foreground">
      {children}
    </p>
  );
}

/**
 * Speech to text of the whole installation: the model that runs inside the server, or a provider that takes the recording (OpenAI, or any
 * address that works like it). Voice notes from outside people use the same choice, so it is the administrator's. The key is write-only:
 * it is sealed in the browser, stored encrypted, and never shown again.
 */
export function TranscribeForm({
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
  onSave: (patch: TranscribeSettingsPatch) => Promise<void>;
  onSaveKey: (secret: string) => Promise<void>;
  onRemoveKey: () => Promise<void>;
  onTest: () => Promise<TranscribeTest>;
}) {
  const { t } = useTranslation(["studio", "common"]);
  const [draft, setDraft] = useState<TranscribeDraft>(draftOfSettings(saved));
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"save" | "key" | "test" | undefined>();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string }>();
  // The draft follows what is saved when that changes (first load, a save).
  useEffect(() => setDraft(draftOfSettings(saved)), [saved]);
  const set = (patch: Partial<TranscribeDraft>) => {
    setMessage(undefined);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const dirty = !sameDraft(draft, draftOfSettings(saved));
  const remote = draft.provider === "openai" || draft.provider === "compatible";
  const off = draft.provider === "off";
  const current = draftOfSettings(saved);
  const keyState = saved.transcribeKey ?? "none";
  const savedRemote = current.provider === "openai" || current.provider === "compatible";
  const destination = destinationOf(draft.provider, draft.baseUrl);
  const needsAddress = draft.provider === "compatible" && !draft.baseUrl.trim();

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
          transcribeProvider: draft.provider,
          transcribeModel: draft.model.trim(),
          transcribeLanguage: draft.language.trim(),
          transcribeBaseUrl: draft.provider === "compatible" ? draft.baseUrl.trim() : "",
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
      <section className="space-y-1" aria-label={t("transcribe.title")}>
        <h3 className="text-sm font-medium">{t("transcribe.title")}</h3>
        <Note>
          {t(BY_KEY[current.provider], {
            destination: destinationOf(current.provider, current.baseUrl) ?? "",
          })}{" "}
          {t("askAdmin")}
        </Note>
      </section>
    );

  return (
    <form onSubmit={submit} className="space-y-4" aria-label={t("transcribe.title")}>
      <h3 className="text-sm font-medium">{t("transcribe.title")}</h3>
      <Select
        title={t("transcribe.who")}
        name="transcribeProvider"
        required={false}
        value={draft.provider}
        options={providerOptions()}
        // A model name belongs to one kind of provider (a Hugging Face repository here, `whisper-1` there): it is cleared with the choice.
        onChange={(e) => set({ provider: e.target.value as TranscribeProvider, model: "" })}
      />
      {off ? (
        <Note>{t("transcribe.offNote")}</Note>
      ) : destination ? (
        <Note role="note">{t("transcribe.sent", { destination })}</Note>
      ) : (
        <Note>{t("transcribe.localNote")}</Note>
      )}
      {draft.provider === "compatible" && (
        <Input
          title={t("transcribe.address")}
          name="transcribeBaseUrl"
          inputMode="url"
          autoComplete="off"
          value={draft.baseUrl}
          // Not translated: a sample address.
          placeholder="https://api.example.com/v1"
          onChange={(e) => set({ baseUrl: e.target.value })}
        />
      )}
      {!off && !remote && localModel === "server" && <Note>{t("localModelServer")}</Note>}
      {!off && (remote || localModel === "own") && (
        <Input
          title={t("transcribe.model")}
          name="transcribeModel"
          autoComplete="off"
          value={draft.model}
          placeholder={
            remote
              ? draft.provider === "openai"
                ? t("transcribe.openaiModel", { model: "whisper-1" })
                : // Not translated: a model's name.
                  "whisper-1"
              : t("transcribe.localModel", { model: "Xenova/whisper-small" })
          }
          onChange={(e) => set({ model: e.target.value })}
        />
      )}
      {!remote && !off && localModel === "own" && <Note>{t("transcribe.modelNote")}</Note>}
      {!off && (
        <>
          <Input
            title={t("transcribe.language")}
            name="transcribeLanguage"
            autoComplete="off"
            value={draft.language}
            placeholder={t("transcribe.languagePlaceholder")}
            onChange={(e) => set({ language: e.target.value })}
          />
          <Note>{t("transcribe.languageHelp")}</Note>
        </>
      )}

      {remote && (
        <div className="space-y-2">
          <Input
            title={t("key.field")}
            name="transcribeKey"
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
          title={dirty ? t("form.testDirty") : t("transcribe.testTitle")}
          onClick={() =>
            void run("test", onTest, (r) =>
              r.ok
                ? {
                    kind: "ok",
                    text: t(savedRemote ? "transcribe.providerAnswered" : "transcribe.modelRan"),
                  }
                : { kind: "error", text: r.message ?? t("form.notWorks") },
            )
          }
        >
          {busy === "test" ? t("form.testing") : t("form.test")}
        </Button>
        <Button type="submit" size="sm" disabled={busy !== undefined || !dirty || needsAddress}>
          {destination ? t("transcribe.saveTo", { destination }) : t("common:save")}
        </Button>
      </div>
    </form>
  );
}

/** The speech-to-text setting of this installation, for Studio and the Chief's installation card. */
export function TranscribeSettings() {
  const { data: saved } = useQuery(installationQueries.get());
  const { data: identity } = useQuery(identityQueries.status());
  const admin = isWorkspaceAdmin(identity);
  if (!saved) return null;
  return (
    <TranscribeForm
      saved={saved}
      admin={admin}
      localModel={isRootIdentity(identity) ? "own" : "server"}
      onSave={async (patch) => void (await installationApi.patch(patch))}
      onSaveKey={async (secret) => void (await installationApi.saveTranscribeKey(secret))}
      onRemoveKey={async () => void (await installationApi.removeTranscribeKey())}
      onTest={() => installationApi.testTranscribe()}
    />
  );
}

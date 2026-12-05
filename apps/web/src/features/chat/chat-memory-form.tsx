import {
  approxTokens,
  CHAT_MEMORY,
  CONTEXT_PRESETS,
  draftOf,
  memoryChanged,
  memoryNumber,
  parseMemoryDraft,
  type MemoryDraft,
  type MemoryPatch,
  type SummaryMode,
} from "@zetta/core/chat-memory";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Input, Select } from "@/components/ui";
import { intlLocale, useTranslation } from "@/i18n";
import type { Bot } from "./chat-client";

const saveRow = "flex flex-wrap items-center justify-end gap-3 border-t pt-4";

const SUMMARY_OPTIONS = [
  { value: "chief", labelKey: "chatMemory.summaryWriter.chief" },
  { value: "bot", labelKey: "chatMemory.summaryWriter.bot" },
  { value: "off", labelKey: "chatMemory.summaryWriter.off" },
] as const satisfies readonly { value: SummaryMode; labelKey: string }[];

const fmt = (n: number) => n.toLocaleString(intlLocale());

function Help({ children }: { children: ReactNode }) {
  return <p className="text-xs text-pretty text-muted-foreground">{children}</p>;
}

export const draftFromBot = (bot: Bot): MemoryDraft => ({
  contextBytes: draftOf(bot.contextBytes),
  summaryMaxChars: draftOf(bot.summaryMaxChars),
  summaryGapBytes: draftOf(bot.summaryGapBytes),
  chatSearchLimit: draftOf(bot.chatSearchLimit),
  summaryMode: bot.summaryMode ?? "chief",
});
const DEFAULTS: MemoryDraft = {
  contextBytes: "",
  summaryMaxChars: "",
  summaryGapBytes: "",
  chatSearchLimit: "",
  summaryMode: "chief",
};

function PresetButton({
  label,
  hint,
  active,
  onPick,
}: {
  label: string;
  hint: string;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={active ? "secondary" : "ghost"}
      aria-pressed={active}
      title={hint}
      onClick={onPick}
    >
      {label}
    </Button>
  );
}

/**
 * What a bot remembers of a chat. Every turn starts fresh and reads the newest part of the chat, up to a size; what falls out of view is
 * kept as a short summary the bot also reads, and it can search the older chats. Every number can be typed; an empty field is the
 * default. The checks are the ones of the server (`@zetta/core/chat-memory`), shown before anything is sent.
 */
export function ChatMemoryForm({
  bot,
  saving,
  error,
  onSave,
}: {
  bot: Bot;
  saving: boolean;
  error?: string | undefined;
  onSave: (patch: MemoryPatch) => void;
}) {
  const { t } = useTranslation(["chat"]);
  const saved = draftFromBot(bot);
  const [draft, setDraft] = useState<MemoryDraft>(saved);
  const [touched, setTouched] = useState(false);
  const parsed = parseMemoryDraft(draft);
  const errors = parsed.ok ? {} : parsed.errors;
  const changed = memoryChanged(draft, bot);
  const set = (patch: Partial<MemoryDraft>) => {
    setTouched(true);
    setDraft((d) => ({ ...d, ...patch }));
  };
  // The package says which fields are wrong; the words are written here, in the language shown.
  const shown = (field: keyof typeof errors) => {
    if (!touched || !errors[field]) return undefined;
    const { min, max } = CHAT_MEMORY[field];
    const range = { min: fmt(min), max: fmt(max) };
    return Number.isInteger(memoryNumber(draft[field]))
      ? t(`chatMemory.wrong.${field}.range`, range)
      : t(`chatMemory.wrong.${field}.whole`, range);
  };
  const bytes = parsed.ok
    ? (parsed.patch.contextBytes ?? CHAT_MEMORY.contextBytes.default)
    : undefined;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (parsed.ok) onSave(parsed.patch);
  }
  const off = draft.summaryMode === "off";
  return (
    <form key={`${bot.id}-${bot.version}`} onSubmit={submit} className="space-y-5">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">{t("chatMemory.reads")}</legend>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("chatMemory.presets")}>
          {CONTEXT_PRESETS.map((p) => (
            <PresetButton
              key={p.id}
              label={t(`chatMemory.preset.${p.id}.label`)}
              hint={t(`chatMemory.preset.${p.id}.hint`, {
                bytes: fmt(p.bytes ?? CHAT_MEMORY.contextBytes.default),
              })}
              active={draft.contextBytes === (p.bytes ? String(p.bytes) : "")}
              onPick={() => set({ contextBytes: p.bytes ? String(p.bytes) : "" })}
            />
          ))}
        </div>
        <Input
          title={t("chatMemory.bytes")}
          name="contextBytes"
          inputMode="numeric"
          autoComplete="off"
          value={draft.contextBytes}
          placeholder={t("chatMemory.defaultValue", {
            value: fmt(CHAT_MEMORY.contextBytes.default),
          })}
          error={shown("contextBytes")}
          onChange={(e) => set({ contextBytes: e.target.value })}
        />
        <Help>
          {bytes === undefined
            ? t("chatMemory.limits", {
                min: fmt(CHAT_MEMORY.contextBytes.min),
                max: fmt(CHAT_MEMORY.contextBytes.max),
              })
            : t("chatMemory.tokens", {
                tokens: fmt(approxTokens(bytes)),
                min: fmt(CHAT_MEMORY.contextBytes.min),
                max: fmt(CHAT_MEMORY.contextBytes.max),
              })}
        </Help>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-medium">{t("chatMemory.summary")}</legend>
        <Select
          title={t("chatMemory.writer")}
          name="summaryMode"
          required={false}
          value={draft.summaryMode}
          options={SUMMARY_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
          onChange={(e) => set({ summaryMode: e.target.value as SummaryMode })}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            title={t("chatMemory.length")}
            name="summaryMaxChars"
            inputMode="numeric"
            autoComplete="off"
            disabled={off}
            value={draft.summaryMaxChars}
            placeholder={t("chatMemory.defaultValue", {
              value: fmt(CHAT_MEMORY.summaryMaxChars.default),
            })}
            error={shown("summaryMaxChars")}
            onChange={(e) => set({ summaryMaxChars: e.target.value })}
          />
          <Input
            title={t("chatMemory.refresh")}
            name="summaryGapBytes"
            inputMode="numeric"
            autoComplete="off"
            disabled={off}
            value={draft.summaryGapBytes}
            placeholder={t("chatMemory.defaultValue", {
              value: fmt(CHAT_MEMORY.summaryGapBytes.default),
            })}
            error={shown("summaryGapBytes")}
            onChange={(e) => set({ summaryGapBytes: e.target.value })}
          />
        </div>
        <Help>
          {t("chatMemory.summaryHelp", {
            lengthMin: fmt(CHAT_MEMORY.summaryMaxChars.min),
            lengthMax: fmt(CHAT_MEMORY.summaryMaxChars.max),
            gapMin: fmt(CHAT_MEMORY.summaryGapBytes.min),
            gapMax: fmt(CHAT_MEMORY.summaryGapBytes.max),
          })}
        </Help>
        {off && <Help>{t("chatMemory.offHelp")}</Help>}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">{t("chatMemory.search")}</legend>
        <Input
          title={t("chatMemory.results")}
          name="chatSearchLimit"
          inputMode="numeric"
          autoComplete="off"
          value={draft.chatSearchLimit}
          placeholder={t("chatMemory.defaultValue", {
            value: CHAT_MEMORY.chatSearchLimit.default,
          })}
          error={shown("chatSearchLimit")}
          onChange={(e) => set({ chatSearchLimit: e.target.value })}
        />
        <Help>
          {t("chatMemory.resultsHelp", {
            min: CHAT_MEMORY.chatSearchLimit.min,
            max: CHAT_MEMORY.chatSearchLimit.max,
          })}
        </Help>
      </fieldset>

      <p className="text-xs text-pretty text-muted-foreground">{t("chatMemory.cost")}</p>
      <div className={saveRow}>
        {error && (
          <p role="alert" className="mr-auto text-sm text-destructive">
            {error}
          </p>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={saving || JSON.stringify(draft) === JSON.stringify(DEFAULTS)}
          onClick={() => set(DEFAULTS)}
        >
          {t("chatMemory.useDefaults")}
        </Button>
        <Button type="submit" size="sm" disabled={saving || !changed || !parsed.ok}>
          {t("chatMemory.save")}
        </Button>
      </div>
    </form>
  );
}

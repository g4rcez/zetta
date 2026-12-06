import { modelOptions as packageModelOptions } from "@zetta/harness/models";

import { t } from "@/i18n";
import type { Bot } from "./chat-client";

export { HARNESSES, isAllowedModel } from "@zetta/harness/models";

/** The package's labels that are words, by model id. Every other label is a brand or model name and is shown as the package has it. */
const MODEL_KEYS = {
  "": "chat:models.harnessDefault",
  "claude-opus-5-5": "chat:models.opus",
  "claude-sonnet-5-5": "chat:models.sonnet",
  "claude-haiku-5-5": "chat:models.haiku",
  opus: "chat:models.latestOpus",
  sonnet: "chat:models.latestSonnet",
  haiku: "chat:models.latestHaiku",
  "openai-codex/gpt-6.2-sol": "chat:models.planSol",
  "openai-codex/gpt-6-luna": "chat:models.planLuna",
  "kimi-coding/kimi-for-coding": "chat:models.kimiCoding",
  auto: "chat:models.auto",
  laya: "chat:models.laya",
  jev: "chat:models.jev",
} as const;
const isWorded = (value: string): value is keyof typeof MODEL_KEYS =>
  Object.hasOwn(MODEL_KEYS, value);

/** `modelOptions` of the package with its words in the language shown. Call it while rendering. */
export const modelOptions = (harness: string, current?: string | null) =>
  packageModelOptions(harness, current).map(({ value, label }) =>
    // A saved model outside the list is labelled with its own id, which is never translated.
    label !== value && isWorded(value) ? { value, label: t(MODEL_KEYS[value]) } : { value, label },
  );

/** Fields copied when duplicating a bot. Only what the owner can see is available (non-owners get blank personality/instructions). */
export function duplicateOf(b: Bot) {
  return {
    name: t("chat:bot.copyName", { name: b.name }),
    description: b.description,
    harness: b.harness,
    model: b.model ?? "",
    personality: b.personality,
    instructions: b.instructions,
    outputStyle: b.outputStyle ?? "default",
    outputStyleId: b.outputStyleId ?? null,
    // The list of people is not copied: a copy of a bot shared with some people starts private.
    visibility: b.visibility === "people" ? ("private" as const) : b.visibility,
  };
}

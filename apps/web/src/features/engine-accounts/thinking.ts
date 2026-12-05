// The words a person reads for each thinking level. Which engine takes which is in @zetta/harness/models.
import { thinkingLevels, type ThinkingLevel } from "@zetta/harness/models";

import { t } from "@/i18n";

const LABEL_KEY = {
  off: "engineAccounts:thinking.off",
  none: "engineAccounts:thinking.none",
  minimal: "engineAccounts:thinking.minimal",
  low: "engineAccounts:thinking.low",
  medium: "engineAccounts:thinking.medium",
  high: "engineAccounts:thinking.high",
  xhigh: "engineAccounts:thinking.xhigh",
  max: "engineAccounts:thinking.max",
  ultra: "engineAccounts:thinking.ultra",
  auto: "engineAccounts:thinking.auto",
} as const satisfies Record<ThinkingLevel, string>;

/** Not a level: the Select adds an empty first option of its own, so "the engine's default" needs a value to be shown. */
export const ENGINE_DEFAULT = "default";

/** Select options of an engine's levels; empty when it has no such setting. Call it while rendering. */
export const thinkingOptions = (harness: string) => {
  const levels = thinkingLevels(harness);
  return levels.length
    ? [
        { value: ENGINE_DEFAULT, label: t("engineAccounts:thinking.default") },
        ...levels.map((v) => ({ value: v as string, label: t(LABEL_KEY[v]) })),
      ]
    : [];
};

// The words a person reads for each thinking level. Which engine takes which is in @zetta/harness/models.
import { thinkingLevels, type ThinkingLevel } from "@zetta/harness/models";

const LABELS: Record<ThinkingLevel, string> = {
  off: "Off",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
  auto: "Auto",
};

/** Not a level: the Select adds an empty first option of its own, so "the engine's default" needs a value to be shown. */
export const ENGINE_DEFAULT = "default";

/** Select options of an engine's levels; empty when it has no such setting. */
export const thinkingOptions = (harness: string) => {
  const levels = thinkingLevels(harness);
  return levels.length
    ? [
        { value: ENGINE_DEFAULT, label: "Engine default" },
        ...levels.map((v) => ({ value: v, label: LABELS[v] })),
      ]
    : [];
};

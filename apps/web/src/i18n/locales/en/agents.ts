export const agents = {
  resumed: "Agents resumed. Routines and waiting messages go on.",
  pausedStopped_one: "Agents paused. {{count}} running turn was stopped.",
  pausedStopped_other: "Agents paused. {{count}} running turns were stopped.",
  paused: "Agents paused. Nothing new starts until you resume.",
  changeError: "Could not change your agents. Please try again.",
  banner:
    "Your agents are paused. Nothing new starts, and routines and messages wait until you resume.",
} as const;

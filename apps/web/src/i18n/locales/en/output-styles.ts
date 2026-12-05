export const outputStyles = {
  custom: "Custom style",
  builtin: {
    default: {
      name: "Default",
      description: "Completes tasks efficiently and gives concise responses.",
    },
    proactive: {
      name: "Proactive",
      description: "Acts immediately, minimizes interruptions, and prefers action over planning.",
    },
    concise: {
      name: "Concise",
      description: "Responds tersely, leading with results and skipping preamble and narration.",
    },
    explanatory: {
      name: "Explanatory",
      description: "Explains its choices and the patterns it follows in the domain.",
    },
    learning: {
      name: "Learning",
      description: "Pauses and asks you to do small pieces of the work for hands-on practice.",
    },
  },
  picker: {
    loading: "Loading styles…",
    builtIn: "Built-in",
    mine: "My styles",
    shared: "Shared with me",
    sharedWithEveryone: "Shared with everyone here.",
    sharedBy: "Shared by {{name}}.",
    missing:
      "The style this bot uses was removed or is no longer shared with you, so the bot writes in the Default style.",
    switchToDefault: "Switch to Default",
  },
} as const;

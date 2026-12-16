export const botSharing = {
  title: "Who can use it",
  description:
    "Choose who in your workspace can find this bot and chat with it. Only the owner edits it.",
  choice: {
    label: "Who can use this bot",
    private: "Only me",
    privateHint: "Good for drafts and personal helpers.",
    people: "Specific people",
    peopleHint: "You pick the people of your workspace who can use it.",
    team: "Everyone in the workspace",
    teamHint: "Teammates can find it and chat with it.",
  },
  picker: {
    legend: "People who can use it",
    find: "Find a person",
    nobody: "There is nobody else in this workspace yet.",
    count: "{{count}} of {{max}} people chosen",
  },
  readOnly: {
    private: "This bot is private to its owner.",
    people: "This bot is shared with some people of the workspace. Only its owner can change who.",
    team: "This bot is shared with everyone in the workspace. Only its owner can change that.",
  },
  adminNote:
    "You change this as an administrator. You can only change who the bot is shared with, nothing else about it.",
  save: "Save",
  accounts: {
    title: "Whose account they use",
    change: "You change this under the bot's plugins.",
  },
  saved: "Sharing saved.",
  review: {
    people_one: "{{count}} person",
    people_other: "{{count}} people",
  },
} as const;

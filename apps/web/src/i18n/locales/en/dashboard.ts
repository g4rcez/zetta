export const dashboard = {
  greeting: {
    morning: "Good morning",
    afternoon: "Good afternoon",
    evening: "Good evening",
  },
  attention: {
    label: "Needs your attention",
    inbox_one: "{{count}} in your inbox",
    inbox_other: "{{count}} in your inbox",
    tasks_one: "{{count}} open tasks",
    tasks_other: "{{count}} open tasks",
    discussions_one: "{{count}} discussions running",
    discussions_other: "{{count}} discussions running",
  },
  examples: {
    label: "Examples",
    title: "Get started with some examples",
    hide: "Hide examples",
    bot: {
      title: "Create a specialist bot",
      hint: "Turn a job into a bot with its own memory",
      prompt: "Create a specialist bot that ",
    },
    routine: {
      title: "Schedule a routine",
      hint: "Have a bot do something on a schedule",
      prompt: "Every weekday at 9am, ",
    },
    team: {
      title: "Set up a team",
      hint: "Group bots around one goal",
      prompt: "Set up a team that ",
    },
  },
  recent: {
    title: "Recent chats",
    untitled: "New chat",
  },
  ask: "Ask {{name}}…",
} as const;

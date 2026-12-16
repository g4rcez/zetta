/** Brief: the Chief's brief schedule (Preferences), the marks on raised cards (Catch up) and a bot's raising list (its settings). */
export const brief = {
  schedule: {
    title: "Brief",
    description:
      "Your Chief writes you one message with what waits on you, what your bots are handling, what finished and what failed or stalled. Things that cannot wait reach you at once; everyday items wait for the brief.",
    mode: "Brief from your Chief",
    on: "On",
    off: "Off",
    days: "Days",
    at: "First brief of the day",
    every: "Then",
    onceADay: "Only once a day",
    everyHours_one: "Every hour until 20:00",
    everyHours_other: "Every {{count}} hours until 20:00",
    preview: "Briefs at {{times}} ({{timezone}}). Change the timezone in your profile.",
    quiet: "When nothing changed and nothing waits, your Chief writes nothing.",
    save: "Save brief times",
    saved: "Brief times saved.",
    issue: {
      time: "Pick a time of day.",
      days: "Pick at least one day, or turn the brief off.",
      interval: "Pick how often the brief comes after the first one.",
    },
  },
  marks: {
    question: "Worth raising?",
    useful: "Useful",
    notUseful: "Not useful",
    paused:
      "This bot stopped raising everyday items for you. Turn it back on from its card or its page.",
  },
  raising: {
    title: "What is worth raising with you",
    intro:
      "One line per mark you gave a card this bot raised, newest first. The bot reads it before it raises anything for you. Edit it freely: only the newest lines are kept.",
    on: "Raises everyday items",
    paused:
      "{{name}} stopped raising everyday items for you after several went unanswered or were marked Not useful. Things that cannot wait still reach you.",
    turnOn: "Turn back on",
    resumed: "It raises everyday items again.",
    list: "What is and is not worth raising",
    placeholder: "Useful: invoices over 1,000",
    count_one: "{{count}} of {{max}} lines",
    count_other: "{{count}} of {{max}} lines",
    save: "Save list",
    saved: "List saved.",
  },
} as const;

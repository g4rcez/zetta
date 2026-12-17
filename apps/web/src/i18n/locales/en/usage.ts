export const usage = {
  page: {
    title: "Usage",
    lede: "How many tokens your bots used. Days are counted in UTC.",
    ledeAll:
      "How many tokens the bots of everyone in this workspace used. Days are counted in UTC.",
    error: "Could not read the usage.",
    export: "Export CSV",
  },
  scope: {
    label: "Whose usage",
    mine: "Mine",
    all: "Everyone",
  },
  period: {
    label: "How far back",
    "7d": "7 days",
    "30d": "30 days",
    "90d": "90 days",
    "12m": "12 months",
  },
  bars: {
    label: "One bar per",
    day: "Day",
    week: "Week",
    month: "Month",
  },
  group: {
    label: "Group by",
    bot: "Bot",
    model: "Model",
    person: "Person",
  },
  tokens: {
    total: "Total tokens",
    input: "Input",
    output: "Output",
    cacheRead: "Cache read",
    cacheWrite: "Cache write",
    runs_one: "{{formatted}} run",
    runs_other: "{{formatted}} runs",
    share: "{{value}} of the total",
  },
  chart: {
    day: "Tokens per day",
    week: "Tokens per week",
    month: "Tokens per month",
    weekOf: "Week of {{date}}",
  },
  cost: {
    total: "Cost",
    column: "Cost",
    runs_one: "{{count}} run reported a cost",
    runs_other: "{{formatted}} runs reported a cost",
    note: "Only Claude Code reports a cost; runs of other engines are counted but add nothing here. On a subscription account the cost is what the same runs would cost with an API key.",
  },
  table: {
    bot: "By bot",
    model: "By model",
    person: "By person",
    name: "Name",
    runs: "Runs",
    total: "Total",
    empty: "No bot ran in this period.",
    top_one: "Only the biggest row is listed.",
    top_other: "Only the {{formatted}} biggest rows are listed.",
    noBot: "No bot",
    removedBot: "Removed bot",
    removedPerson: "Removed person",
    learning: "Background learning",
    unknownEngine: "Unknown engine",
    defaultModel: "default model",
    modelNote:
      "A run records its engine, not its model. The model shown is the one the bot is set to now.",
  },
  reported: {
    none: "The engines used in this period do not report tokens, so only the runs are counted.",
    some_one:
      "Tokens come from {{reported}} of {{formatted}} run: some engines do not report them.",
    some_other:
      "Tokens come from {{reported}} of {{formatted}} runs: some engines do not report them.",
  },
} as const;

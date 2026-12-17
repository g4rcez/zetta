export const connectedApps = {
  page: {
    title: "Connected apps",
    lede: "Every app your Composio account offers. Connect one to your own account and your bots can use it.",
    empty: "Composio listed no apps.",
    emptyFiltered: "No app matches that.",
    loadError: "Could not load the apps.",
    loadMore: "Show more apps",
    bots: "A bot uses these apps once the Composio plugin is switched on for it:",
    botsLink: "choose the bots in Plugins",
  },
  filter: {
    region: "Find an app",
    search: "Search apps",
    category: "Category",
    all: "All",
  },
  card: {
    connect: "Connect",
    disconnect: "Disconnect",
    tools_one: "{{count}} action",
    tools_other: "{{count}} actions",
  },
  state: {
    connected: "Connected",
    notConnected: "Not signed in",
  },
  needsPlugin: {
    text: "Connect your Composio account first: it holds the apps you sign in to.",
    link: "Set up Composio in Plugins",
  },
} as const;

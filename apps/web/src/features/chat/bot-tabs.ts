// Apart from the page: the route reads the address with it, and what a route's `validateSearch` imports loads with every page.

/** Order and grouping of the page. A registered section missing here lands in "More", so a new one still shows up. */
/** The bot page's tabs (the `tab` search param), each a set of sections. A section not listed here shows under Setup. */
export const BOT_TABS = [
  {
    id: "setup",
    labelKey: "settings.tabs.setup",
    ids: [
      "stats", // the first thing on the bot's page; the setup sections follow on scroll
      "general",
      "sharing",
      "picture",
      "personality",
      "chat-memory",
      "output-style",
      "voice",
      "budget",
      "origin",
      "teams",
      "peers",
      "delete",
    ],
  },
  {
    id: "skills",
    labelKey: "settings.tabs.skills",
    ids: ["claude", "learning", "lessons", "raising", "hooks", "decision"],
  },
  {
    id: "plugins",
    labelKey: "settings.tabs.plugins",
    ids: ["plugins", "accounts", "inbound", "bot-address", "database"],
  },
  { id: "routines", labelKey: "settings.tabs.routines", ids: ["routines"] },
  {
    id: "computer",
    labelKey: "settings.tabs.computer",
    ids: ["code", "computer", "computer-copies"],
  },
  { id: "approvals", labelKey: "settings.tabs.approvals", ids: ["approvals"] },
  {
    id: "quality",
    labelKey: "settings.tabs.quality",
    ids: ["progress", "performance", "saved-tests", "history"],
  },
] as const;
export type BotTab = (typeof BOT_TABS)[number]["id"];
export const parseBotTab = (v: unknown): BotTab | undefined =>
  BOT_TABS.some((t) => t.id === v && t.id !== "setup") ? (v as BotTab) : undefined;

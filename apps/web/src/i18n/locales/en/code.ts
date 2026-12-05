export const code = {
  access: "Code access",
  on: "On",
  off: "Off",
  saved: "Code access saved.",
  turnedOff: "Code access is off.",
  identitySaved: "Commit identity saved.",
  enabled:
    "This bot can clone repositories, read and edit code, run git, create branches, commit and push in your own persistent code directory. For private repositories and pushes, add a GitHub account under Accounts and require it for this bot.",
  disabled: "This bot cannot run git or touch code.",
  commitAs: "Commit as",
  identity: {
    gitConfig: "Server git config (default)",
    bot: "This bot ({{address}})",
    account: "My account email",
    custom: "Custom email",
  },
  help: {
    gitConfig:
      "Commits use the git name and email configured on the server. If it has none, they use the bot address.",
    bot: "Commits use the bot's name and its own address.",
    account: "Commits use your Zetta account name and email. They show in the repository history.",
    custom: "Commits use the bot's name and the email below.",
  },
  email: "Commit email",
  emailPlaceholder: "you@example.com",
} as const;

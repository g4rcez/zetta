/** Engine accounts: the engines to pick, installing one, signing in and which account runs a bot. */
export const engineAccounts = {
  engine: {
    decision: "Decision model",
    fixture: "Offline test",
    notInstalled: "Not installed",
    agui: "AG-UI agent",
  },
  agui: {
    title: "AG-UI agents",
    description:
      "An agent you run elsewhere that speaks AG-UI can be a bot's engine. Zetta sends it each turn and shows its answer in the chat; its calls to Zetta's tools go through the same checks and approval cards as any bot's.",
    add: "Add an agent",
    name: "Name",
    namePlaceholder: "Research agent",
    url: "Address",
    urlPlaceholder: "https://agents.example.com/run",
    urlHelp:
      "The agent's AG-UI endpoint. Private and local addresses work only when the administrator allows them.",
    framework: "Built on (optional)",
    frameworkPlaceholder: "The framework, in your words",
    header: "Authorization header (optional)",
    headerHelp:
      "Sent as the Authorization header, such as “Bearer …”. It is stored encrypted, never shown again and never given to a bot.",
    save: "Add agent",
    saved: "Agent added.",
    empty: "No agents yet.",
    remove: "Remove",
    removeQuestion: "Remove this agent? Bots that run on it stop until you choose another engine.",
    removed: "Agent removed.",
    pick: "Agent",
    choose: "Choose an agent",
    unknown: "An agent that is no longer registered",
    none: "Add an agent in Studio > Accounts first.",
    edit: "Edit",
    editTitle: "Edit {{name}}",
    newHeader: "New authorization header",
    newHeaderHelp:
      "Leave it empty to keep the saved header. A new value replaces it; the saved one is never shown.",
    removeHeader: "Remove the header",
    saveChanges: "Save changes",
    updated: "Agent saved. Bots that run on it use the new details from their next message.",
  },
  thinking: {
    default: "Engine default",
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
  },
  account: {
    providerKey: "{{provider}} key",
    kindLogin: "Signed in",
    kindToken: "Subscription token",
    kindApiKey: "API key",
    needsContainer:
      "This server runs bots directly on the computer, which cannot keep one person's account from another. Accounts work here once the person who runs the server turns containers on.",
    signedOut: "Signed out",
    inUse: "In use",
    stillSignedOut:
      "Still signed out. Sign in again with Connect another account, then disconnect this one.",
    worksAgain: "{{name}} works again.",
    isInUse: "{{name}} is the account in use.",
    useThis: "Use this one",
    disconnect: "Disconnect",
    disconnectQuestion:
      "Disconnect {{name}}? What Zetta stored for it is removed. Bots that used it use your other account for this engine, or ask you to connect one.",
    disconnected: "{{name}} disconnected.",
    goneLogin:
      "The engine says this sign-in is gone, so your bots do not run on it. Sign in again, or try it again if you already did.",
    goneSecret: "Your bots do not run on it. Try it again once it works, or connect a new one.",
  },
  disconnected: {
    title: "{{engine}} is disconnected",
    connect:
      "{{name}} runs on {{engine}}, which is not signed in. Connect it again for the bot to answer.",
    chooseAccount:
      "{{name}} is set to a workspace account of {{engine}} that is signed out. Choose another account in the bot's settings, or ask an administrator to connect it again.",
    chooseKey:
      "{{name}} runs {{engine}} on a key chosen for it, and the provider refused that key. Choose another one in the bot's settings, under Accounts this bot needs.",
    owner:
      "{{name}} runs on its owner's {{engine}} account, which is signed out. Ask the owner to connect it again.",
    computer:
      "{{name}} runs {{engine}} on a computer, where it is not signed in. Sign in to {{engine}} on that computer, then send a message.",
    openSettings: "Open the bot's settings",
    later: "Not now",
  },
  workspace: {
    label: "The workspace's {{engine}} account: {{name}}",
    account: "The workspace's account",
    isInUse: "{{name}} is the workspace's account in use.",
    disconnectOneOfSeveral:
      "Disconnect {{name}}? Bots set to it go back to their owner's account. If it was the one in use, the oldest other one that works takes its place.",
    disconnectOnly:
      "Disconnect the workspace's account? People with no account of their own stop running on it.",
    disconnected: "The workspace's account is disconnected.",
  },
  guided: {
    connected: "Account connected.",
    failed: "The sign-in did not finish.",
    starting: "Starting…",
    again: "Start again",
    start: "Start sign-in",
    startingOnServer: "Starting the sign-in on the server…",
    approve: "Open the sign-in page and approve:",
    openPage: "Open the sign-in page",
    enterCode: "Enter this one-time code there:",
    codeSent: "Code sent. Waiting for the sign-in to accept it…",
    codeField: "Code from the sign-in page",
    sending: "Sending…",
    sendCode: "Send the code",
    comeBack: "Come back here. This page notices by itself when you are signed in.",
  },
  paste: {
    connected: "Account connected. What you pasted is stored encrypted and is not shown again.",
    notSealed:
      "This server cannot store a token or a key yet: its connection key is not set. Ask the person who runs it.",
    whose: "Whose key",
    token: "Token",
    key: "Key",
    name: "Name (optional)",
    connect: "Connect",
  },
  connect: {
    forWorkspace:
      "For the whole workspace: everyone here with no account of their own for this engine runs on the one in use, and what they send counts against it. While another is in use, this one waits until you pick it or a bot is set to it.",
    how: "How to connect",
    choose: "Choose how you want to connect.",
  },
  area: {
    yours: "Your {{engine}} accounts",
    workspace: "The workspace's {{engine}} accounts",
    covered: "No account of yours. Your bots run on the workspace's account.",
    shares:
      "No account of yours. Your bots run on the server's own sign-in, which everyone here shares.",
    notShared:
      "No account of yours. Nobody's sign-in is shared on this server: connect yours for your bots to answer.",
    required: "No account of yours. Connect one: this server runs bots only on an account.",
    connectAnother: "Connect another account",
    connectMine: "Connect my account",
    anotherForWorkspace: "Connect another for the workspace",
    oneForWorkspace: "Connect one for the workspace",
  },
  signIn: {
    label: {
      claude: "Sign in with your Claude subscription",
      chatgpt: "Sign in with your ChatGPT plan",
      pasteToken: "Paste a token",
      pasteKey: "Paste an API key",
      copilot: "Sign in with GitHub Copilot",
      xai: "Sign in with SuperGrok or X Premium",
      kimi: "Sign in with Kimi Code",
      meta: "Sign in with Meta",
    },
    help: {
      claude:
        "Zetta opens Claude's own sign-in. You approve in your browser and paste the code it shows back here.",
      claudeToken:
        "On your own computer run `claude setup-token`, sign in, and paste the token it prints.",
      codex:
        "Zetta starts Codex's own sign-in and shows a link and a one-time code. You enter the code on that page.",
      omp: "Zetta starts OMP's own sign-in. You approve in your browser and paste the code or the final address back here.",
      pi: "Zetta starts Pi's own sign-in and shows a link and a one-time code. You enter the code on that page.",
      piMeta:
        "Zetta starts Pi's own sign-in and shows a link and a one-time code. You enter the code on that page. Meta's sign-in cannot be renewed: when it ends, you sign in again.",
      anthropicKey:
        "A key from the Anthropic Console. Usage is billed to the key's account, per use.",
      openaiKey: "A key from the OpenAI platform. Usage is billed to the key's account, per use.",
      modelKey:
        "A key of the provider whose models this bot uses. Usage is billed to the key's account, per use.",
      piKey:
        "A key of the provider whose models this bot uses. Claude models need one. Usage is billed to the key's account, per use.",
      deepseekKey:
        "A key from the DeepSeek platform. Usage is billed to the key's account, per use.",
      cursorKey: "A key from your Cursor dashboard. Usage is billed to the key's account, per use.",
    },
  },
  fallbacks: {
    title: "Backup accounts",
    hint: "When this bot's account reaches its limit, the next account on this list takes over the same message. Order matters: the first is tried first.",
    none: "No backup accounts. When the account reaches its limit the bot waits, or uses its backup engine if it has one.",
    list: "Backup accounts of the bot",
    position: "Position {{number}}",
    resting: "Resting, back {{when}}",
    up: "Move up",
    down: "Move down",
    remove: "Remove from the list",
    add: "Add a backup account",
    choose: "Choose an account",
    noneToAdd: "Every account you can use is already listed, or none is connected for this engine.",
    save: "Save backup accounts",
    saved: "Backup accounts saved.",
    full: "Up to {{max}} backup accounts.",
    session:
      "A backup account starts a new conversation with the bot: it does not carry the first account's saved session.",
    ofWorkspace: "{{name}} (workspace)",
  },
  choice: {
    askerHelp:
      "Others run this bot on an account of their own. In a room it runs on the account of whoever opened the room.",
    roomsHelp:
      "People in a room with this bot need no account of their own: their messages count against this account.",
    everyoneHelp:
      "Everyone who talks to this bot runs on this account, and their messages count against it. They need none of their own.",
    ofWorkspace: "Workspace · {{name}}",
    ofWorkspaceSignedOut: "Workspace · {{name}} (signed out)",
    saved: "Saved.",
    account: "Account",
    myDefault: "My account in use for this engine",
    workspaceDefault: "The workspace's account in use",
    noAccountYet: "No account of mine yet",
    covered: "You have none of your own for {{engine}}: this runs on the workspace's account.",
    none: "You have no account for {{engine}}.",
    connectInStudio: "Connect one in Studio {{gt}} Accounts",
    usedFor: "This account is used",
    asker: "In my chats only",
    rooms: "In my chats, and for everyone in my rooms",
    everyone: "For everyone who talks to this bot",
    codeWarning:
      "A bot with code access can read the sign-in it runs on, so whoever can chat with it may get at this account.",
    engine: "Engine",
    model: "Model",
    thinking: "Thinking",
    ownerTitle: "Your account for this bot",
    title: "How this bot runs",
    ownerHint: "Which account runs this bot, yours or the workspace's, and who else runs on it.",
    ownerPaysHint:
      "This bot runs on its owner's engine and account, so you need no account of your own for it.",
    otherHint:
      "This bot is someone else's, and its owner sets how it runs. What you send counts against your account.",
  },
  install: {
    downloading: "Downloading {{engine}}… This can take a few minutes. You may leave this page.",
    explain:
      "Zetta downloads the official {{engine}} program, checks it against the published checksum and keeps it in its own folder. Everyone on this server can then use it.",
    action: "Install {{engine}}",
    yourself: "Or install it yourself on the server:",
    asked: "You asked the administrator. Catch up tells you when it is installed.",
    ask: "Ask the administrator to install it",
    image: "Whoever runs the server rebuilds the image, from the Zetta folder:",
    command: "Whoever runs the server types this on that computer:",
    missing: "{{engine}} is not installed on this server",
    botsOn: "Bots on {{engine}}",
    tryOne: "These bots run on it. Send one a message to try it:",
  },
  limits: {
    title: "AI limits",
    resting: "Resting, back {{when}}",
    lede: "What each connected account may still use: Claude, ChatGPT, Copilot and the rest.",
    refresh: "Check again",
    refreshing: "Checking…",
    checked: "Checked {{when}}",
    workspace: "Workspace",
    empty: "No accounts connected yet.",
    connect: "Connect one in Accounts",
    openAccounts: "Open Accounts",
    note: "Read from each vendor's own usage data. Zetta keeps a reading for two minutes. Numbers can differ by a few percent from what the vendor's own page shows.",
    uncovered: {
      badge: "No account",
      connect: "Connect {{engine}}",
      server_login_one:
        "{{count}} bot runs on this server's own sign-in, which Zetta cannot read the limits of.",
      server_login_other:
        "{{count}} bots run on this server's own sign-in, which Zetta cannot read the limits of.",
      no_account_one: "{{count}} bot has no account for this engine, so it cannot run.",
      no_account_other: "{{count}} bots have no account for this engine, so they cannot run.",
    },
    window: {
      five_hour: "5-hour window",
      weekly: "Weekly",
      weekly_opus: "Weekly · Opus",
      weekly_sonnet: "Weekly · Sonnet",
      monthly_premium: "Premium requests this month",
    },
    used: "{{percent}}% used",
    unlimited: "Unlimited",
    counts: "{{used}} of {{total}} used",
    resets: "Resets {{when}}",
    resetDue: "Reset due, check again",
    state: {
      per_use: "Billed per use. A key has no cap to show here.",
      unsupported: "This account's vendor shows no limits here.",
      signed_out: "Signed out. Sign in again to see its limits.",
      expired: "The sign-in is old. Run a bot on this account to renew it, then check again.",
      refused: "The vendor sent no limits for this account.",
      unreachable: "Could not reach the vendor. Try again in a moment.",
    },
  },
} as const;

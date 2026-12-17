/**
 * Topic names of the live channel (`GET /api/events`). A topic only says "this changed": it carries no data, so the web app asks
 * the normal read route again and that route keeps deciding who may see what.
 */
export const topics = {
  conversations: "conversations",
  conversation: (id: string) => `conversation:${id}`,
  /** A message of the chat was pinned or unpinned. Apart from this, pins only change with the chat when it has some. */
  conversationPins: (id: string) => `pins:${id}`,
  /** The person rated a reply of the chat. Nothing else changes what the thumbs show. */
  conversationFeedback: (id: string) => `feedback:${id}`,
  rooms: "rooms",
  discussion: (id: string) => `discussion:${id}`,
  /** The running turn of a chat saved new steps or activity: its turn state refetches (a chat follows its stream for the rest). */
  turn: (conversationId: string) => `turn:${conversationId}`,
  /** A plugin's connection state changed on its server (for example a WhatsApp session got linked): its status and pairing queries refetch. */
  pluginStatus: (pluginId: string) => `plugin-status:${pluginId}`,
  botStatus: "bot-status",
  bots: "bots",
  /** A bot's saved tests ran or changed, or a reply of it was rated: its History, Saved tests and Performance sections refetch. */
  botQuality: (botId: string) => `bot-quality:${botId}`,
  /** A bot's lessons or the reading of its chats changed (a lesson started, was kept or dropped, a reading ended): its Lessons section refetches. */
  botLearning: (botId: string) => `bot-learning:${botId}`,
  attention: "attention",
  /** A sign-in session was ended, or one came online: the list of devices the person is signed in on refetches. */
  sessions: "sessions",
  /** A computer was paired, shared, removed, or connected or disconnected: the list of paired computers refetches. */
  devices: "devices",
  routines: "routines",
  /** A workflow run paused, woke or ended (also by itself, on a timer or after a card was answered): the run list refetches. */
  workflows: "workflows",
  /** A task was added, changed, moved, paused or removed (also by a bot): the board, a task page and the bots' current task refetch. */
  tasks: "tasks",
  /** A project, its members or its rooms changed: the project list and pages refetch. Task changes reach them through `tasks`. */
  projects: "projects",
  /** The company chart (seats, holders, who reports to whom) changed: the Organization page refetches. */
  org: "org",
  /** A canvas was created, renamed, shared or deleted: the list of canvases refetches. What is on a board arrives over its own socket. */
  canvases: "canvases",
  /** A review, its versions or notes changed (also by a bot): the review list and an open review refetch. */
  reviews: "reviews",
  /** A file or folder of the workspace drive changed (also by a bot): the file list refetches. */
  drive: "drive",
  portals: "portals",
  budgets: "budgets",
  proposals: "proposals",
  /** The person paused or resumed all their agents. */
  agents: "agents",
  /** A run of a playground started or finished, or the playground changed. */
  playground: (id: string) => `playground:${id}`,
  /** An app was published, changed or rolled back, or one of its calls started, waited for approval or finished. */
  apps: "apps",
  /** An engine started or finished installing, or was asked for: engine readiness refetches. */
  engines: "engines",
  /** A service the server runs (Firecrawl) started or finished installing, was removed or was asked for. */
  services: "services",
  /** The update status changed (a check finished, the `zetta` program on the host came or went, an update started or ended): the Update page refetches. */
  updates: "updates",
  /** Events may have been missed (a server link dropped, or the stream reconnected): refetch what is on screen. */
  resync: "resync",
} as const;

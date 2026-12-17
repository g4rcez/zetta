// The registry of server settings: product behaviour, limits and security policy that used to live in environment variables and now live in
// the database (table `zetta.setting`), per installation with an optional override per organization (workspace). Only the host's own
// facts stay in the environment (see ./host-env.ts). This file is the one place that says which keys exist, what they mean in plain words
// (Studio is generated from it), what they default to, and how an organization value combines with the installation value.
//
// A default here is the value the code used when the environment variable was unset, so moving a reader to this registry changes nothing
// for an install that never set the variable. A switch is the string `on` or `off`, never a boolean.

import { ASK_POLICIES } from "./action-kinds";

export const SETTING_GROUPS = {
  chat: "Bot runs",
  learning: "Memory and learning",
  knowledge: "Company knowledge",
  integrations: "Integrations",
  limits: "Limits and quotas",
  computers: "Computers",
  security: "Security policy",
  approvals: "Actions that ask first",
} as const;
export type SettingGroup = keyof typeof SETTING_GROUPS;

/** Where a value is stored: for the whole installation, or for one workspace (organization). */
export const SETTING_SCOPE_KINDS = ["installation", "workspace"] as const;
export type SettingScopeKind = (typeof SETTING_SCOPE_KINDS)[number];

export const SWITCH_VALUES = ["on", "off"] as const;
export type SwitchValue = (typeof SWITCH_VALUES)[number];

/** The longest key the table accepts (the column has the same check). */
export const SETTING_KEY_MAX = 64;
/** The largest value the table stores, as text of its JSON. A list of 64 long entries is the biggest thing a setting holds. */
export const SETTING_VALUE_MAX_BYTES = 16_384;

type Common = {
  group: SettingGroup;
  label: string;
  /** Plain words for the person who reads the Studio page: what it does and what happens when it changes. */
  help: string;
  /** `installation`: one value for the server. `organization`: an installation value that an organization may also have its own value for. */
  scope: "installation" | "organization";
  /**
   * For an organization-scoped key. `override`: the organization's value wins. `narrow`: the organization may only be stricter than the
   * installation (a lower number, a capability turned off, fewer entries); a looser value is ignored.
   */
  combine?: "override" | "narrow";
  /** Security policy: only a person changes it, never a bot or an MCP client. */
  sensitive: boolean;
  /**
   * `person`: a workspace administrator may change it for their workspace, but never a bot or an MCP client (a bot must not decide when
   * it has to ask). Absent: whoever `sensitive` allows.
   */
  changedBy?: "person";
  /** Every migrated reader reads the value on each use, so a change needs no restart. */
  applies: "now";
  /** The environment variable this setting replaces. The first start after an upgrade imports it once (modules/settings/import-env.ts). */
  env: string;
  /** Older names of the same variable, read after `env`. */
  envAlso?: readonly string[];
  /**
   * Turns the text of the variable into a candidate value, the way the old reader understood it (`=== "1"`, `!== "off"`). Undefined: the
   * text is used as it is (a number for an integer). Returning undefined skips the import for that variable.
   */
  fromEnv?: (raw: string) => unknown;
};
export type SwitchDef = Common & { type: "switch"; default: SwitchValue };
export type IntegerDef = Common & {
  type: "integer";
  default: number;
  min: number;
  max: number;
  /** Shown beside the number: `ms`, `bytes`, `runs`. */
  unit?: string;
};
export type TextDef = Common & {
  type: "text";
  default: string;
  maxLength: number;
  /** For a text that is not free: the plain-words reason a non-empty value is refused, or null when it is fine. Empty always means "the default". */
  validate?: (text: string) => string | null;
};
export type ListDef = Common & {
  type: "list";
  default: readonly string[];
  maxItems: number;
  itemMaxLength: number;
  /** When set, only these entries are accepted. */
  options?: readonly string[];
  /** The list may not be empty (the old reader fell back to its default on an empty list). */
  nonEmpty?: boolean;
};
export type ChoiceDef = Common & { type: "choice"; default: string; options: readonly string[] };
export type SettingDef = SwitchDef | IntegerDef | TextDef | ListDef | ChoiceDef;

const switchFromEnv = {
  /** Old reader: on unless the variable is `off`. */
  unlessOff: (raw: string): SwitchValue => (raw.trim().toLowerCase() === "off" ? "off" : "on"),
  /** Old reader: off unless the variable is `on`. */
  onlyOn: (raw: string): SwitchValue => (raw.trim().toLowerCase() === "on" ? "on" : "off"),
  /** Old reader: off unless the variable is `1`. */
  onlyOne: (raw: string): SwitchValue => (raw.trim() === "1" ? "on" : "off"),
};
/** The old readers read a number from digits only, ignoring blank and nonsense (the default stayed). */
const integerFromEnv = (raw: string): number | undefined => {
  const text = raw.trim();
  return /^\d+$/.test(text) ? Number(text) : undefined;
};
/** Splits the text; with `only`, names it does not know are dropped, as the old readers did (empty then means "the default", so it is skipped). */
const listFromEnv = (separator: string, only?: readonly string[]) => (raw: string) => {
  const items = raw
    .split(separator)
    .map((x) => x.trim())
    .filter((x) => x && (!only || only.includes(x)));
  return only && items.length === 0 ? undefined : items;
};

/** Computers a person may pick. Mirrors `computerDrivers` and `computerOsList` in @zetta/db (a server test keeps them equal). */
export const VM_DRIVER_NAMES = ["cua", "agent-desktop"] as const;
export const VM_OS_NAMES = ["debian", "ubuntu", "android"] as const;

const GIB = 1024 ** 3;

/** An address with an http or https scheme and a host, no user name or password in it. */
const httpUrl = (label: string) => (text: string) => {
  try {
    const u = new URL(text);
    if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password)
      return `"${label}" must be an http or https address without a user name or password.`;
    return null;
  } catch {
    return `"${label}" must be an address such as http://127.0.0.1:3010.`;
  }
};

export const SETTINGS = {
  // Bot runs
  claudeLiveInput: {
    group: "chat",
    label: "Messages reach Claude Code while it works",
    help: "On: a message you send while Claude Code is working is read by it right away. Off: the message waits until the run ends, as with the other engines.",
    type: "switch",
    default: "on",
    scope: "organization",
    combine: "override",
    sensitive: false,
    applies: "now",
    env: "ZETTA_CLAUDE_LIVE_INPUT",
    fromEnv: switchFromEnv.unlessOff,
  },
  unattendedSteps: {
    group: "chat",
    label: "Steps before work nobody is watching is paused",
    help: "A routine run, a task follow-up, a goal loop step or a bot asked by another bot in a room may take this many tool steps in one run. Then it is paused and you get one card in your Inbox: Keep going, or Stop here. A chat turn you started and still have open is not paused. Steps can be counted for Claude Code only.",
    type: "integer",
    default: 100,
    min: 1,
    max: 10_000,
    unit: "steps",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_UNATTENDED_STEPS",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  unattendedMinutes: {
    group: "chat",
    label: "Minutes before work nobody is watching is paused, on engines without steps",
    help: "Engines other than Claude Code do not show their steps, so a run of theirs that nobody is watching is paused after this many minutes instead, with the same card in your Inbox. 0 means no time limit.",
    type: "integer",
    default: 30,
    min: 0,
    max: 1440,
    unit: "minutes",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_UNATTENDED_MINUTES",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  lightRuns: {
    group: "chat",
    label: "Light background runs",
    help: "On: background work that only reads text, such as the daily reading of chats for lessons, runs Claude Code without the person's own settings, tools and MCP servers. It costs far fewer tokens. Off: the full run.",
    type: "switch",
    default: "off",
    scope: "organization",
    combine: "override",
    sensitive: false,
    applies: "now",
    env: "ZETTA_LIGHT_RUNS",
    fromEnv: switchFromEnv.onlyOn,
  },
  hostSkills: {
    group: "chat",
    label: "Skills from the server's home folder",
    help: "On: every bot can use the skills found in the server user's home folders (~/.claude/skills and ~/.agents/skills), picked with / in the chat. Off: only skills saved in Zetta. The folders belong to one person on the server, so everyone who can chat with a bot would see them.",
    type: "switch",
    default: "off",
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_HOST_SKILLS",
    fromEnv: switchFromEnv.onlyOn,
  },
  // Memory and learning
  memoryLearn: {
    group: "learning",
    label: "Bots learn into memory on their own",
    help: "On: bots write what they learn from finished work into memory. Off: they only write when someone asks them to.",
    type: "switch",
    default: "on",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_MEMORY_LEARN",
    envAlso: ["ZETTA_WIKI_LEARN"],
    fromEnv: switchFromEnv.unlessOff,
  },
  lessonBatch: {
    group: "learning",
    label: "Daily reading of chats for lessons",
    help: "On: once a day, bots read recent chats for lessons, for the people who have it on in Lessons. Off: the daily reading stops for everyone.",
    type: "switch",
    default: "on",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_LESSON_BATCH",
    fromEnv: switchFromEnv.unlessOff,
  },
  chiefBrief: {
    group: "learning",
    label: "Brief from the Chief",
    help: "On: at the times each person chooses in Preferences (08:00 on weekdays and every 4 hours after, unless they change it), their Chief writes one message with what waits on them, what their bots are handling, what finished and what failed. Nothing is written when nothing changed and nothing waits. Off: no brief for anyone.",
    type: "switch",
    default: "on",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_CHIEF_BRIEF",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  raiseQuietAfter: {
    group: "learning",
    label: "Ignored items before a bot stops raising everyday items",
    help: "When this many everyday items a bot raised for a person in a row got no answer for a day or were marked Not useful, the bot stops raising everyday items for that person, and one card says so until the person turns it back on. Items that cannot wait still reach them.",
    type: "integer",
    default: 3,
    min: 2,
    max: 20,
    unit: "items",
    scope: "organization",
    combine: "override",
    sensitive: false,
    applies: "now",
    env: "ZETTA_RAISE_QUIET_AFTER",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  // Company knowledge
  embedding: {
    group: "knowledge",
    label: "Meaning-based search in company knowledge",
    help: "On: the server computes embeddings with a local model (the first use downloads it) so searches find meaning, not only words. Off: keyword search only.",
    type: "switch",
    default: "on",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_EMBEDDING",
    fromEnv: switchFromEnv.unlessOff,
  },
  // Integrations
  mcpMemberStdio: {
    group: "integrations",
    label: "Members may run local MCP commands",
    help: "On: members, not only the administrator, can add MCP servers that run as a command on this machine, from the allowed list. Off: only the administrator can. A local command runs as the server's own user, so keep it off unless everyone is trusted.",
    type: "switch",
    default: "off",
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_MCP_MEMBER_STDIO",
    fromEnv: switchFromEnv.onlyOne,
  },
  mcpAllowlist: {
    group: "integrations",
    label: "Allowed local MCP commands",
    help: "Commands an administrator allows as local MCP servers, one per line: the program and its arguments separated by spaces, without a shell. Anything not listed (and not built in) cannot run.",
    type: "list",
    default: [],
    maxItems: 64,
    itemMaxLength: 400,
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_MCP_ALLOWLIST",
    fromEnv: listFromEnv(";"),
  },
  toolSearchThreshold: {
    group: "integrations",
    label: "Tools one plugin or MCP server may list to a bot",
    help: "A bot is shown every tool of a plugin or MCP server up to this number. Past it, the bot gets a search for that plugin or server instead and looks a tool up when it needs one, so a server with hundreds of tools does not fill the bot's context. An organization can choose its own number.",
    type: "integer",
    default: 50,
    min: 1,
    max: 2000,
    unit: "tools",
    scope: "organization",
    combine: "override",
    sensitive: false,
    applies: "now",
    env: "ZETTA_TOOL_SEARCH_THRESHOLD",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  // Limits and quotas
  harnessMax: {
    group: "limits",
    label: "Bot runs at once, in total",
    help: "How many bot runs may work at the same time on this server. More wait for a free place.",
    type: "integer",
    default: 8,
    min: 1,
    max: 1000,
    unit: "runs",
    scope: "installation",
    sensitive: false,
    applies: "now",
    env: "ZETTA_HARNESS_MAX",
    fromEnv: integerFromEnv,
  },
  harnessMaxPerUser: {
    group: "limits",
    label: "Bot runs at once, per person",
    help: "How many bot runs one person may have working at the same time. An organization can lower it.",
    type: "integer",
    default: 4,
    min: 1,
    max: 1000,
    unit: "runs",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_HARNESS_MAX_PER_USER",
    fromEnv: integerFromEnv,
  },
  harnessWaitMs: {
    group: "limits",
    label: "How long a run waits for a place",
    help: "When all places are taken, a run waits this long (in milliseconds) before it gives up. 0 means it does not wait.",
    type: "integer",
    default: 300_000,
    min: 0,
    max: 3_600_000,
    unit: "ms",
    scope: "installation",
    sensitive: false,
    applies: "now",
    env: "ZETTA_HARNESS_WAIT_MS",
    fromEnv: integerFromEnv,
  },
  roomConcurrency: {
    group: "limits",
    label: "Room turns at once",
    help: "How many turns of bots talking in rooms may run at the same time. A turn started by a person's own message does not wait for this limit.",
    type: "integer",
    default: 4,
    min: 1,
    max: 1000,
    unit: "turns",
    scope: "installation",
    sensitive: false,
    applies: "now",
    env: "ZETTA_ROOM_CONCURRENCY",
    fromEnv: integerFromEnv,
  },
  artifactsQuota: {
    group: "limits",
    label: "Artifact storage per person",
    help: "The most one person may keep as artifacts, in bytes (the default is 5 GB). Nothing is deleted to make room: publishing over the limit is refused. An organization can lower it.",
    type: "integer",
    default: 5 * GIB,
    min: 1,
    max: 1024 * GIB * 1024,
    unit: "bytes",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_ARTIFACTS_QUOTA",
    fromEnv: integerFromEnv,
  },
  // Computers
  vmMaxPerUser: {
    group: "computers",
    label: "Computers per person",
    help: "How many computers (desktops in a container) one person may have, running or stopped. 0 means none. An organization can lower it.",
    type: "integer",
    default: 4,
    min: 0,
    max: 1000,
    unit: "computers",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_VM_MAX_PER_USER",
    fromEnv: integerFromEnv,
  },
  vmMaxRunningPerUser: {
    group: "computers",
    label: "Running computers per person",
    help: "How many of a person's computers may run at the same time. An organization can lower it.",
    type: "integer",
    default: 2,
    min: 0,
    max: 1000,
    unit: "computers",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_VM_MAX_RUNNING_PER_USER",
    fromEnv: integerFromEnv,
  },
  vmMaxRunning: {
    group: "computers",
    label: "Running computers on the server",
    help: "How many computers may run at the same time on this server, for everyone together.",
    type: "integer",
    default: 6,
    min: 0,
    max: 10_000,
    unit: "computers",
    scope: "installation",
    sensitive: false,
    applies: "now",
    env: "ZETTA_VM_MAX_RUNNING",
    fromEnv: integerFromEnv,
  },
  androidMaxRunningPerUser: {
    group: "computers",
    label: "Phones running at once for each person",
    help: "How many Android phones one person may have running at the same time. A phone is an emulator, much heavier than a desktop, so the default is one.",
    type: "integer",
    default: 1,
    min: 0,
    max: 8,
    unit: "phones",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_ANDROID_MAX_RUNNING_PER_USER",
    fromEnv: integerFromEnv,
  },
  androidMemoryMb: {
    group: "computers",
    label: "Memory of a phone",
    help: "The memory each running Android phone may use, in megabytes. The emulator needs at least 2 GB; 4 GB is comfortable.",
    type: "integer",
    default: 4096,
    min: 2048,
    max: 32_768,
    unit: "MB",
    scope: "installation",
    sensitive: false,
    applies: "now",
    env: "ZETTA_ANDROID_MEMORY_MB",
    fromEnv: integerFromEnv,
  },
  androidCpus: {
    group: "computers",
    label: "Processors of a phone",
    help: "How many processors each running Android phone may use.",
    type: "integer",
    default: 2,
    min: 1,
    max: 16,
    unit: "processors",
    scope: "installation",
    sensitive: false,
    applies: "now",
    env: "ZETTA_ANDROID_CPUS",
    fromEnv: integerFromEnv,
  },
  vmDrivers: {
    group: "computers",
    label: "What can drive a computer",
    help: "The tools a person may pick to operate a computer: cua (the default) and agent-desktop. At least one. An organization can only remove some.",
    type: "list",
    default: ["cua"],
    maxItems: VM_DRIVER_NAMES.length,
    itemMaxLength: 40,
    options: VM_DRIVER_NAMES,
    nonEmpty: true,
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_VM_DRIVERS",
    fromEnv: listFromEnv(",", VM_DRIVER_NAMES),
  },
  vmOs: {
    group: "computers",
    label: "Systems a new computer can use",
    help: "The systems a person may pick for a new computer: debian (the default), ubuntu and android (a phone, which needs Linux with KVM). The image of each one must be built on the server. At least one. An organization can only remove some.",
    type: "list",
    default: ["debian"],
    maxItems: VM_OS_NAMES.length,
    itemMaxLength: 40,
    options: VM_OS_NAMES,
    nonEmpty: true,
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_VM_OS",
    fromEnv: listFromEnv(",", VM_OS_NAMES),
  },
  computerCopiesQuota: {
    group: "computers",
    label: "Size limit of saved copies",
    help: "The most the daily saved copies may take, compressed, in bytes (the default is 5 GB). It applies to each series on its own: the browser sign-ins of each bot, and the working folder of each person, saved once for all their bots. The oldest copies go first to make room; a single copy bigger than this is not saved, and the bot's page says so. An organization can lower it.",
    type: "integer",
    default: 5 * GIB,
    min: 1,
    max: 1024 * GIB * 1024,
    unit: "bytes",
    scope: "organization",
    combine: "narrow",
    sensitive: false,
    applies: "now",
    env: "ZETTA_COMPUTER_COPIES_QUOTA",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  firecrawlUrl: {
    group: "integrations",
    label: "Firecrawl server address (Local)",
    help: "The Firecrawl every person who picks Local in the Firecrawl plugin uses. Zetta fills it when the administrator installs Firecrawl from Plugins > Firecrawl, and clears it on removal. It can also hold the address of a Firecrawl you run yourself. Empty: Local is not available.",
    type: "text",
    default: "",
    maxLength: 512,
    validate: httpUrl("Firecrawl server address"),
    scope: "installation",
    sensitive: false,
    applies: "now",
    env: "ZETTA_FIRECRAWL_URL",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  egressProxy: {
    group: "integrations",
    label: "Proxy for sites that block this server",
    help: "An http or https proxy address, such as http://proxy.example.net:8080, that bots and plugins may send a request through when a site refuses this server's address (a bot check, a block). It is used when nobody has a computer shared with the bot in the Zetta desktop app, and only for web requests on ports 80 and 443. It cannot hold a user name or password: use a proxy that allows this server's address. Empty: none.",
    type: "text",
    default: "",
    maxLength: 512,
    validate: httpUrl("Proxy address"),
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_EGRESS_PROXY",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  homeEgress: {
    group: "integrations",
    label: "Let blocked requests go out through a person's computer",
    help: "On: when a site refuses this server's address (a bot check, a block), a bot or a plugin may send that one request out through the computer of the person it works for, if they shared it with the bot in the Zetta desktop app; the person is asked for each site. Off: nothing is sent through anyone's computer, and plugins and bots behave as they did before. Also switches off the administrator's proxy address.",
    type: "switch",
    default: "on",
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_HOME_EGRESS",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  // Security policy
  allowPrivateNetwork: {
    group: "security",
    label: "Let the server call private network addresses",
    help: "On: the server may call addresses on this computer or on your network, such as a speech server, a Home Assistant or a WhatsApp server on the LAN. Off: only public addresses. With it on, anyone who can type an address into a plugin can point the server at your network.",
    type: "switch",
    default: "off",
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_ALLOW_PRIVATE_NETWORK",
    fromEnv: switchFromEnv.onlyOne,
  },
  codeAccess: {
    group: "security",
    label: "Bots may run code",
    help: "On: a bot whose owner turned on code access may run commands. Off: no bot runs code, whatever its own setting says. An organization can turn it off for its own people, never on.",
    type: "switch",
    default: "on",
    scope: "organization",
    combine: "narrow",
    sensitive: true,
    applies: "now",
    env: "ZETTA_CODE_ACCESS",
    fromEnv: switchFromEnv.unlessOff,
  },
  hostRunner: {
    group: "security",
    label: "Playgrounds and apps run on the server itself",
    help: "The server runner starts a script as the server's own user, in no container, so it can read what the server can read. Auto: allowed on a local install, off once Zetta is open to the network, with Docker too. On: every member and their bots may use it. Off: nobody. Code access must be on as well.",
    type: "choice",
    default: "auto",
    options: ["auto", "on", "off"],
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_HOST_RUNNER",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  serverLogin: {
    group: "security",
    label: "People without an agent account run on the server's own sign-in",
    help: "Each person can connect their own subscription or key to an engine (Studio > Accounts). Allowed: a person who has none for an engine runs on the sign-in of the server's own user, which everyone then shares, as it was before accounts. Off: a bot answers only on an account, the person's own or one its owner shares, and asks the person to connect one otherwise.",
    type: "choice",
    default: "allowed",
    options: ["allowed", "off"],
    scope: "installation",
    sensitive: true,
    applies: "now",
    env: "ZETTA_SERVER_LOGIN",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  auditRetention: {
    group: "security",
    label: "How long the activity trail keeps its events",
    help: "The activity trail (runs, approvals, role and setting changes) is sealed each day so a copy can be checked later. After this time the sealed events are removed; their seals stay, and still prove the chain, but the events themselves can no longer be recomputed. Each workspace may set its own time; with none set, the server's value counts. Forever: nothing is removed.",
    type: "choice",
    default: "forever",
    options: ["1y", "2y", "5y", "forever"],
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_AUDIT_RETENTION",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  portals: {
    group: "security",
    label: "Client portals",
    help: "A client portal is a page a person without an account opens from a link, to see what was shared with them, leave notes and, with an approver link, approve or ask for changes. It only works when this server can be reached from the internet. Off: no portal opens, whatever links exist.",
    type: "choice",
    default: "off",
    options: ["off", "on"],
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_PORTALS",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  sendSourceCheck: {
    group: "security",
    label: "Check what a bot sends against what it read",
    help: "Hold: before a bot sends or saves something for other people (a mail, a message, an invitation, a document), its links, addresses, identifiers, quotes and amounts are compared with what the bot read in the conversation. A step with an item found nowhere is held and the bot is told to read it back or take it out; if it tries the same again, you get one card to send it anyway or drop it. Off: nothing is compared. The comparison needs the bot's tool results, which only Claude Code reports; steps of other engines pass.",
    type: "choice",
    default: "hold",
    options: ["hold", "off"],
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_SEND_SOURCE_CHECK",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  // Actions that ask first (./action-kinds.ts): one setting per kind.
  askFirstDelete: {
    group: "approvals",
    label: "Deleting",
    help: "A bot deletes or removes something (a message, a file, an event, a record). Members choose: on the approval card a person may allow it once, for the chat or always for that bot. Ask every time: the card offers only to allow it once or deny, and an answer a person saved earlier for this kind waits until this is switched back.",
    type: "choice",
    default: "members_choose",
    options: ASK_POLICIES,
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_ASK_FIRST_DELETE",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  askFirstSend: {
    group: "approvals",
    label: "Sending to other people",
    help: "A bot sends something to other people (a mail, a message, a reply). Members choose: on the approval card a person may allow it once, for the chat or always for that bot. Ask every time: the card offers only to allow it once or deny, and an answer a person saved earlier for this kind waits until this is switched back.",
    type: "choice",
    default: "members_choose",
    options: ASK_POLICIES,
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_ASK_FIRST_SEND",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  askFirstShare: {
    group: "approvals",
    label: "Sharing and access",
    help: "A bot gives access to something (shares it, makes a shared link, invites or adds people). Members choose: on the approval card a person may allow it once, for the chat or always for that bot. Ask every time: the card offers only to allow it once or deny, and an answer a person saved earlier for this kind waits until this is switched back.",
    type: "choice",
    default: "members_choose",
    options: ASK_POLICIES,
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_ASK_FIRST_SHARE",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  askFirstPost: {
    group: "approvals",
    label: "Publishing",
    help: "A bot publishes something in public (a post, a public comment). Members choose: on the approval card a person may allow it once, for the chat or always for that bot. Ask every time: the card offers only to allow it once or deny, and an answer a person saved earlier for this kind waits until this is switched back.",
    type: "choice",
    default: "members_choose",
    options: ASK_POLICIES,
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_ASK_FIRST_POST",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  askFirstPay: {
    group: "approvals",
    label: "Payments",
    help: "A bot pays, buys, transfers money or changes a paid plan. Members choose: on the approval card a person may allow it once, for the chat or always for that bot. Ask every time: the card offers only to allow it once or deny, and an answer a person saved earlier for this kind waits until this is switched back.",
    type: "choice",
    default: "ask_every_time",
    options: ASK_POLICIES,
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_ASK_FIRST_PAY",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
  askFirstCredentials: {
    group: "approvals",
    label: "Passwords and security",
    help: "A bot changes a password, an API key, two-factor sign-in or a security setting. Members choose: on the approval card a person may allow it once, for the chat or always for that bot. Ask every time: the card offers only to allow it once or deny, and an answer a person saved earlier for this kind waits until this is switched back.",
    type: "choice",
    default: "members_choose",
    options: ASK_POLICIES,
    scope: "organization",
    combine: "override",
    sensitive: false,
    changedBy: "person",
    applies: "now",
    env: "ZETTA_ASK_FIRST_CREDENTIALS",
    // This setting never was a variable, so nothing is imported for it.
    fromEnv: () => undefined,
  },
} as const satisfies Record<string, SettingDef>;

/**
 * Variables that held a secret and are **not** imported: a secret needs an owning administrator (a sealed connection), so it is never
 * copied from the environment. The server only warns when one is still set, and the variable has no effect. The value says where to save it.
 */
export const SECRETS_NOT_IMPORTED: Readonly<Record<string, string>> = {
  ZETTA_WAHA_API_KEY: "Studio > Plugins > WhatsApp > Server for everyone",
  ZETTA_TRANSCRIBE_API_KEY: "Studio > Voice > Speech to text",
  ZETTA_SPEECH_API_KEY: "Studio > Voice > Text to speech",
};

/**
 * Variables of the voice and of the shared WhatsApp server that were removed because the database already holds the value. The server
 * imports each one once into the settings of the first workspace (`importLegacyVoiceSettings`), only while nobody has chosen; after
 * that the variable has no effect. They are named here (and not in the importer) so the guard of `host-env.ts` sees one list.
 */
export const LEGACY_VOICE_ENV = {
  transcribe: "ZETTA_TRANSCRIBE",
  transcribeModel: "ZETTA_TRANSCRIBE_MODEL",
  transcribeLanguage: "ZETTA_TRANSCRIBE_LANGUAGE",
  speechLocal: "ZETTA_SPEECH_LOCAL",
  speechModel: "ZETTA_SPEECH_MODEL",
  wahaUrl: "ZETTA_WAHA_URL",
} as const;

export type SettingKey = keyof typeof SETTINGS;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export type SettingValue<K extends SettingKey = SettingKey> = (typeof SETTINGS)[K] extends {
  type: "switch";
}
  ? SwitchValue
  : (typeof SETTINGS)[K] extends { type: "integer" }
    ? number
    : (typeof SETTINGS)[K] extends { type: "list" }
      ? string[]
      : string;
/** What a value can be, before the key is known. */
export type AnySettingValue = SwitchValue | number | string | string[];

export const isSettingKey = (key: unknown): key is SettingKey =>
  typeof key === "string" && Object.hasOwn(SETTINGS, key);
export const settingDef = (key: SettingKey): SettingDef => SETTINGS[key];
export const isSensitiveSetting = (key: SettingKey): boolean => SETTINGS[key].sensitive;
/** A key a bot or an MCP client never changes: security policy, and the keys that say when a bot has to ask. */
export const isPersonOnlySetting = (key: SettingKey): boolean =>
  SETTINGS[key].sensitive || (SETTINGS[key] as SettingDef).changedBy === "person";
/** A copy of the default, so nobody changes the registry through the array they were handed. */
export const settingDefault = <K extends SettingKey>(key: K): SettingValue<K> => {
  const value = SETTINGS[key].default as unknown;
  return (Array.isArray(value) ? [...value] : value) as SettingValue<K>;
};

export type ParsedSetting<T> = { ok: true; value: T } | { ok: false; error: string };
const hasControl = (text: string) =>
  [...text].some((c) => {
    const n = c.charCodeAt(0);
    return n < 32 || n === 127;
  });
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** Validates and normalises a value against a definition. Exported for tests of definitions the registry does not use yet. */
export function parseWithDef(def: SettingDef, raw: unknown): ParsedSetting<AnySettingValue> {
  switch (def.type) {
    case "switch":
      return raw === "on" || raw === "off"
        ? { ok: true, value: raw }
        : fail(`Choose "on" or "off" for "${def.label}".`);
    case "integer": {
      if (typeof raw !== "number" || !Number.isInteger(raw))
        return fail(`"${def.label}" must be a whole number.`);
      if (raw < def.min || raw > def.max)
        return fail(`"${def.label}" must be between ${def.min} and ${def.max}.`);
      return { ok: true, value: raw };
    }
    case "text": {
      if (typeof raw !== "string") return fail(`"${def.label}" must be text.`);
      const text = raw.trim();
      if (hasControl(text)) return fail(`"${def.label}" cannot hold control characters.`);
      if (text.length > def.maxLength)
        return fail(`"${def.label}" can have at most ${def.maxLength} characters.`);
      const why = text && def.validate ? def.validate(text) : null;
      if (why) return fail(why);
      return { ok: true, value: text };
    }
    case "choice":
      return typeof raw === "string" && def.options.includes(raw)
        ? { ok: true, value: raw }
        : fail(`"${def.label}" must be one of: ${def.options.join(", ")}.`);
    case "list": {
      if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string"))
        return fail(`"${def.label}" must be a list of text entries.`);
      const items: string[] = [];
      for (const item of raw as string[]) {
        const text = item.trim();
        if (!text) continue;
        if (hasControl(text))
          return fail(`An entry of "${def.label}" cannot hold control characters.`);
        if (text.length > def.itemMaxLength)
          return fail(
            `Each entry of "${def.label}" can have at most ${def.itemMaxLength} characters.`,
          );
        if (def.options && !def.options.includes(text))
          return fail(
            `"${text}" is not allowed in "${def.label}". Choose from: ${def.options.join(", ")}.`,
          );
        if (!items.includes(text)) items.push(text);
      }
      if (items.length > def.maxItems)
        return fail(`"${def.label}" can have at most ${def.maxItems} entries.`);
      if (def.nonEmpty && items.length === 0)
        return fail(`"${def.label}" needs at least one entry.`);
      return { ok: true, value: items };
    }
  }
}

/** Validates and normalises a value for a key (trims text, drops empty and repeated list entries). The error is written for the person who typed it. */
export function parseSettingValue<K extends SettingKey>(
  key: K,
  raw: unknown,
): ParsedSetting<SettingValue<K>> {
  const result = parseWithDef(SETTINGS[key], raw);
  if (!result.ok) return result;
  if (JSON.stringify(result.value).length > SETTING_VALUE_MAX_BYTES)
    return fail(`"${SETTINGS[key].label}" is too large.`);
  return result as ParsedSetting<SettingValue<K>>;
}

/** The candidate value of a legacy environment variable, or undefined when the text cannot be a value. Not validated: pass it to `parseSettingValue`. */
export function settingFromEnv(key: SettingKey, raw: string): unknown {
  const def: SettingDef = SETTINGS[key];
  if (!raw.trim()) return undefined;
  if (def.fromEnv) return def.fromEnv(raw);
  if (def.type === "integer") return integerFromEnv(raw);
  return raw;
}

export type SettingSource = "organization" | "installation" | "default";

/**
 * The value that counts, from the values stored for the organization and for the installation (each already parsed, or undefined when
 * nothing is stored) and the default. `override`: the organization's value wins. `narrow`: the organization may only be stricter, so a
 * looser value is ignored. An installation-scoped key never reads an organization value.
 */
export function effective<K extends SettingKey>(
  key: K,
  layers: {
    organization?: SettingValue<K> | undefined;
    installation?: SettingValue<K> | undefined;
  },
): { value: SettingValue<K>; source: SettingSource } {
  const def: SettingDef = SETTINGS[key];
  const base: { value: SettingValue<K>; source: SettingSource } =
    layers.installation !== undefined
      ? { value: layers.installation, source: "installation" }
      : { value: settingDefault(key), source: "default" };
  const org = layers.organization;
  if (def.scope !== "organization" || org === undefined) return base;
  if (def.combine !== "narrow") return { value: org, source: "organization" };
  switch (def.type) {
    case "switch":
      return org === "off" && base.value === "on" ? { value: org, source: "organization" } : base;
    case "integer":
      return (org as number) < (base.value as number)
        ? { value: org, source: "organization" }
        : base;
    case "list": {
      const allowed = new Set(base.value as string[]);
      const kept = (org as string[]).filter((item) => allowed.has(item));
      const narrowed = (base.value as string[]).filter((item) => kept.includes(item));
      return narrowed.length < (base.value as string[]).length
        ? { value: narrowed as SettingValue<K>, source: "organization" }
        : base;
    }
    default:
      return { value: org, source: "organization" };
  }
}

/** Every registry entry as the Studio page and the API show it: the definition without functions. */
export function settingMeta(key: SettingKey) {
  const { fromEnv: _fromEnv, ...meta } = SETTINGS[key] as SettingDef;
  return { key, ...meta, default: settingDefault(key) as AnySettingValue };
}

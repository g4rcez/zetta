import { chiefSchemas } from "./schemas";

/** The block kinds only the chief may send (`zetta:bot`, `zetta:routine`, ...). */
export const CHIEF_KINDS: ReadonlySet<string> = new Set(Object.keys(chiefSchemas));
/** Actions that only read. Every other action of a chief kind changes something and waits for the user's approval. */
export const READS = new Set([
  "list",
  "get",
  "export",
  "test",
  "dry_run",
  "preview",
  "vms",
  "status",
  "suggestions",
  "works_with",
  "stats",
]);

/**
 * Chief kinds that the administrator's own bots may send too, not only the Chief. A read answers at once and every change is still a card
 * the administrator approves. Anyone else's bot, and a bot the administrator only shares with the team, is refused.
 */
export const ADMIN_BOT_KINDS: ReadonlySet<string> = new Set(["org"]);
export const adminBotMay = (
  kind: string,
  who: { ownerUserId: string },
  actor: { userId: string; isAdmin: boolean },
) => ADMIN_BOT_KINDS.has(kind) && actor.isAdmin && who.ownerUserId === actor.userId;
/**
 * Chief kinds whose reads any of the person's own bots may send too (not only the Chief and the administrator's bots). The lessons a bot
 * follows are the person's own; every change still waits for the Chief and the person's approval.
 */
const OWN_BOT_READ_KINDS: ReadonlySet<string> = new Set(["lessons"]);
export const ownBotMay = (
  kind: string,
  action: string,
  who: { ownerUserId: string },
  actor: { userId: string },
) => OWN_BOT_READ_KINDS.has(kind) && READS.has(action) && who.ownerUserId === actor.userId;
/**
 * `engine` puts a program on the server, so it is asked for only by the person themself, in their own message to the Chief: not in a
 * routine or goal loop, a room (an escalation from another bot is one), a chat with outside people, or beside a bot someone else owns.
 * Pure: the chat service passes the turn's scope.
 */
export const askedDirectly = (
  scope:
    | {
        startedBy?: "user_message" | "server";
        policy: "default" | "inbound";
        discussionId?: string;
        loopId?: string;
        shared?: string;
      }
    | undefined,
) =>
  scope?.startedBy === "user_message" &&
  scope.policy === "default" &&
  !scope.discussionId &&
  !scope.loopId &&
  !scope.shared;
export const DIRECT_ONLY_KINDS: ReadonlySet<string> = new Set(["engine"]);
export const directOnlyMessage = (kind: string) =>
  `${kind}: only the person who runs this server can ask for this, in their own message to the Chief. Tell them to ask the Chief directly.`;

/** What a bot is told when it may not use a chief kind. */
export const chiefOnlyMessage = (kind: string) =>
  ADMIN_BOT_KINDS.has(kind)
    ? `${kind}: only the administrator's own bots can use the company chart.`
    : `${kind}: only the chief can do this.`;

/** A call the chief tools handle: a chief kind, or removing a task (the one task action only the chief has). */
export const isChiefCall = (c: { kind: string; args: unknown }) =>
  CHIEF_KINDS.has(c.kind) ||
  (c.kind === "task" && (c.args as { action?: string }).action === "remove");

/**
 * Chief reads whose result carries words someone other than the person chose (a page, a listing, an author), so what the Chief reads
 * next counts as outside content like a page: a write in the same turn waits for a card. The table is by KIND and ACTION. Every read of
 * the person's own setup (their bots, routines, rooms, teams, lessons, ...) stays out of it. The owner can revert an entry by
 * deleting its line; a new Chief read needs a line here or in `OWN_SETUP_READS` below, with a reason (read-classification.test.ts fails
 * until it has one; chief-read-outside-text.test.ts shows what an entry here does).
 */
export const OUTSIDE_TEXT_READS: Record<string, readonly string[]> = {
  // Card titles name the chat an outside person wrote from (inbound/service.ts).
  attention: ["list"],
  // Name, description and skill text of a bot as its marketplace author wrote them.
  import_bot: ["preview"],
  // A skill can be copied from a public repository: its description and body are its author's words.
  skill_library: ["list", "read"],
  // Text another member's account or a bot proposed for one of the person's items.
  memory_admin: ["suggestions"],
  // The team list of chats other members published (their titles), and a preview of the person's own chat whose title can name the
  // outside chat it came from (inbound/service.ts).
  snapshot: ["list", "preview"],
  // A style another member shared with the installation: its name, description and body are that member's words.
  output_style: ["list", "export"],
  // A project another member owns and listed the person on: its brief (outcome, audience, done when, not included, labels) is theirs.
  project: ["get"],
  // A workspace rule's description is the words of whichever administrator wrote it, possibly another one.
  workspace_rule: ["list"],
};
/**
 * Chief reads that return only the owner's own setup (or numbers, states and lines the server wrote), by KIND and ACTION. Together with
 * the table above it covers every read action: a new one that is in neither fails read-classification.test.ts. The one reason per kind
 * says why its read results are not words someone else chose. Short names that colleagues chose (a member's display name, the name of a
 * bot or project shared with the person) are treated like display names; prose, titles of content and bodies written by another member
 * go in the table above.
 */
export const OWN_SETUP_READS: Record<string, readonly string[]> = {
  // The person's own bots (the list is owner-only); stats and history are counts and version numbers.
  bot: ["list", "get", "stats", "history"],
  // The person's own folders.
  folder: ["list"],
  // Percentages, windows and states of the accounts the bots run on, plus short bot names; no prose.
  limits: ["list"],
  // Every lesson needs quotes from the person's own words as evidence, and the list is the person's own.
  lessons: ["list", "stats"],
  // The person's own mailboxes: address, label, state and server hosts; never a password or a message.
  mailbox: ["list", "get"],
  // A bot's own number and its settings, written by the server; the call list is a normalized number, a status and a length, never what was said.
  phone: ["get", "list", "calls"],
  // The server's settings registry, read by administrators only; no setting holds a secret.
  setting: ["list", "get"],
  // The apps a bot uses and whose account each one is: catalog names and choices the server wrote.
  account_use: ["list"],
  // Which programs this server can install and their state, written by the server.
  engine: ["list"],
  // The company chart, edited by administrators only; holders are shown by display name.
  org: ["list", "works_with"],
  // The list holds project names (short labels, also of projects other members listed the person on); the brief is in the table above.
  project: ["list"],
  // The person's own routines and their triggers; a trigger's reason is a line the server wrote.
  routine: ["list", "get"],
  // The person's own teams (the list is owner-only); members are shown by display name.
  team: ["list", "get"],
  // The person's own artifacts: title, kind, size.
  artifacts: ["list"],
  // The plugin catalog the server ships and which of them the person turned on; the tests list tool names.
  plugins: ["list", "test"],
  // The MCP servers the person added themself and which bot uses which.
  mcp_server: ["list"],
  // The rules the person set on a bot; a dry run answers about the text the Chief passed in.
  hook: ["list", "dry_run"],
  // A bot's Claude Code settings and assets, added through the person's own route and approved by them.
  claude: ["list"],
  // The person's own open rooms: titles and status (rooms are opened by the person's own bots).
  room: ["list"],
  // The person's own preferences and profile lines.
  preferences: ["get"],
  // The person's own chats (kind chat, not inbound): their titles come from the person's messages.
  conversation: ["list"],
  // The person's own workflows and their steps.
  workflow: ["list", "get"],
  // The person's own computers: name and kind.
  computer: ["vms"],
  // Sources (the person's own feeds and accounts) by name; briefing returns a card for the person, it reads nothing.
  source: ["list", "briefing"],
  // Counts and a status code of the person's own indexed documents.
  company_docs: ["status"],
  // The person's own connected accounts by provider and label; never a key.
  connection: ["list"],
  // The person's own browser profiles: name, mode, revoked.
  browser_profile: ["list"],
  // How the person set a bot to decide; a preview answers about the text the Chief passed in.
  decision: ["get", "preview"],
  // The person's own incoming-message routes: plugin, bot, filter the person set, interval.
  inbound_route: ["list"],
};
export const readsOutsideText = (c: { kind: string; args: unknown }) =>
  OUTSIDE_TEXT_READS[c.kind]?.includes((c.args as { action?: string }).action ?? "") ?? false;

export const isChiefWrite = (c: { kind: string; args: unknown }) =>
  CHIEF_KINDS.has(c.kind) && !READS.has((c.args as { action?: string }).action ?? "");

/** One proposal kind carries every chief action; the patch names the tool. */
export const CHIEF_PROPOSAL = "chief_action" as const;
/**
 * The only proposals the end-of-turn auto-apply may approve for the user, on a turn that read no outside content. Everything else
 * stays a card, so a new kind (or a kind that exists because the turn could not be trusted, like `bot_permission`) waits for a click
 * unless someone adds it here on purpose. It was a deny list; a grant to a bot slipped through it (docs/security/plan.md C3).
 */
export const AUTO_APPLY = [
  "config",
  "create_bot",
  "create_routine",
  "create_workflow",
  "create_vm",
  "open_discussion",
  "start_loop",
] as const;

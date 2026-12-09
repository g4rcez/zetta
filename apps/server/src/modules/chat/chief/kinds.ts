import { chiefSchemas } from "./schemas";

/** The block kinds only the chief may send (`zetta:bot`, `zetta:routine`, ...). */
export const CHIEF_KINDS: ReadonlySet<string> = new Set(Object.keys(chiefSchemas));
/** Actions that only read. Every other action of a chief kind changes something and waits for the user's approval. */
const READS = new Set([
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
 * the person's own setup (their bots, routines, rooms, teams, projects, lessons, ...) stays out of it. The owner can revert an entry by
 * deleting its line; a new Chief read needs a line here or a reason to stay out (see chief-read-outside-text.test.ts).
 */
const OUTSIDE_TEXT_READS: Record<string, readonly string[]> = {
  // Card titles name the chat an outside person wrote from (inbound/service.ts).
  attention: ["list"],
  // Name, description and skill text of a bot as its marketplace author wrote them.
  import_bot: ["preview"],
  // A skill can be copied from a public repository: its description and body are its author's words.
  skill_library: ["list", "read"],
  // Text another member's account or a bot proposed for one of the person's items.
  memory_admin: ["suggestions"],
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

/**
 * The approval cards that "Always allow for this bot" never covers. One list, shared by the server (which decides) and the web (which hides
 * the button), so the two cannot disagree.
 *
 * Some cards are never remembered: a permission grant (rm, sudo, mail), skills from outside, host code, a new computer, a plugin's
 * question and a room brief from outside people. Each of those is a decision about one specific thing, not a kind of change.
 */
export const NEVER_REMEMBERED: ReadonlySet<string> = new Set([
  "bot_permission",
  "install_skills",
  "publish_app",
  "create_vm",
  "tool_resume",
  "discussion_brief",
]);

/**
 * Chief tools whose changes are never remembered, whatever the action: one rule would cover every action of the tool. The company chart is
 * shared by everyone and an administrator's choice each time (adding a seat and removing one are not the same decision). A mailbox: which
 * bot reads the person's mail, and disconnecting it, are decisions about one mailbox each time. A server setting changes the behaviour of the whole
 * installation: each one is its own decision. So is installing an agent CLI on the server. Whose account a bot uses at an app: lending the
 * owner's mail or calendar to teammates is a decision about one bot and one app, which a stale "always" must not approve. A workspace rule
 * binds every bot of the workspace: each rule is its own decision.
 */
export const NEVER_REMEMBERED_TOOLS: ReadonlySet<string> = new Set([
  "org",
  "team:people",
  "workflow_gate",
  "mailbox",
  "phone",
  "setting",
  "engine",
  "account_use",
  "workspace_rule",
]);

/**
 * Calls a held bot action may carry that make its card never remembered. Putting a bot's computer back to a saved copy replaces its
 * files and sign-ins: a person decides each time, for one named day.
 */
export const NEVER_REMEMBERED_CALLS: ReadonlySet<string> = new Set(["computer_copies"]);

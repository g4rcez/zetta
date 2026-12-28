import { ACCOUNT_USES } from "@zetta/db/schema/features";

/**
 * Whose account at an app a bot uses when someone other than its owner talks to it. The owner chooses it per plugin, on the bot.
 * Pure: `mcp.ts` reads the rows, the plugin service runs the call (docs/decisions/bot-account-use.md).
 *
 * - `each_person`: the person talking uses the account they connected themselves. The owner's account is never used for anybody else.
 *   This is the default, and what every bot did before the setting existed.
 * - `owner`: the owner's own account, for everyone who may use the bot.
 * - `team`: the workspace's shared account of that plugin.
 *
 * For the owner nothing changes: they always use what they bound themselves.
 */
export { ACCOUNT_USES };
export type AccountUse = (typeof ACCOUNT_USES)[number];

/** Plugins that hold a person's private data: mail, calendar, files, contacts, bookmarks. A bot that is shared never lends the owner's by default. */
export const PERSONAL_DATA_PLUGINS: ReadonlySet<string> = new Set([
  "mail",
  "mailbox",
  "google",
  "microsoft",
  "apple",
  "ics",
  "x",
]);

/** Whose account one binding is. `owner` names it for the audit: a person's id, or `team:<server id>`. */
export type AccountOf = {
  use: AccountUse;
  /** `person`: the account of the person talking. `owner`: the bot owner's, lent to them. `team`: the workspace's. */
  of: "person" | "owner" | "team";
  owner: string;
};

type Row = {
  id: string;
  name: string;
  ownerUserId: string;
  sharing: "private" | "team";
  toolsMode: "all" | "selected";
  allowedTools: string[];
};

/** A plugin the bot's owner set up that the person talking has no account for. It is never replaced by the owner's account. */
export type MissingAccount = { name: string; use: "each_person" | "team" };

const mark = <T extends Row>(
  b: T,
  use: AccountUse,
  of: AccountOf["of"],
): T & { account: AccountOf } => ({
  ...b,
  account: { use, of, owner: b.sharing === "team" ? `team:${b.id}` : b.ownerUserId },
});
const ofOwn = (b: Row): AccountOf["of"] => (b.sharing === "team" ? "team" : "person");

/**
 * The bindings a person's turn with a bot may use, and whose account each one is.
 *
 * `own` are the person's own bindings of the bot. `owners` are the bindings of the bot's owner, with the owner's choice; pass none when
 * the person is the owner, or may not see the bot. `team` are the workspace's shared configurations. `adjustable` says which plugins
 * take a choice at all (see `takesAccountUse`): every other one stays with the person's own bindings.
 */
export function resolveAccounts<T extends Row>(p: {
  own: readonly T[];
  owners: readonly (T & { accountUse: AccountUse })[];
  team: readonly T[];
  adjustable: (name: string) => boolean;
}): { bound: (T & { account: AccountOf })[]; missing: MissingAccount[] } {
  const chosen = new Map<string, AccountUse>();
  for (const o of p.owners)
    if (p.adjustable(o.name) && !chosen.has(o.name)) chosen.set(o.name, o.accountUse);
  const bound: (T & { account: AccountOf })[] = [];
  const missing: MissingAccount[] = [];
  const mine = (name: string) => p.own.filter((b) => b.name === name);
  // What the owner did not set up stays as the person bound it.
  for (const b of p.own) if (!chosen.has(b.name)) bound.push(mark(b, "each_person", ofOwn(b)));
  for (const [name, use] of chosen) {
    const lent = p.owners.filter((o) => o.name === name);
    if (use === "owner") {
      const theirs = lent.filter((o) => o.sharing === "private");
      // The owner's own account is gone (unbound since): nothing is lent, and the person is back on their own.
      if (theirs.length) {
        for (const { accountUse: _use, ...o } of theirs)
          bound.push(mark(o as unknown as T, "owner", "owner"));
        continue;
      }
    }
    if (use === "team") {
      const shared = p.team.find((t) => t.name === name && t.sharing === "team");
      if (!shared) {
        missing.push({ name, use: "team" });
        continue;
      }
      // The tools the owner allowed apply to everyone the bot is shared with.
      const access = lent.find((o) => o.id === shared.id) ?? lent[0]!;
      bound.push(
        mark(
          { ...shared, toolsMode: access.toolsMode, allowedTools: access.allowedTools },
          "team",
          "team",
        ),
      );
      continue;
    }
    const own = mine(name);
    if (!own.length) missing.push({ name, use: "each_person" });
    for (const b of own) bound.push(mark(b, "each_person", ofOwn(b)));
  }
  return { bound, missing };
}

/** The choices the owner has for one plugin, given what exists. `each_person` is always one. */
export function accountChoices(p: { ownBound: boolean; teamExists: boolean }): AccountUse[] {
  return [
    "each_person",
    ...(p.ownBound ? (["owner"] as const) : []),
    ...(p.teamExists ? (["team"] as const) : []),
  ];
}

import { describe, expect, test } from "bun:test";
import { accountChoices, resolveAccounts, type AccountUse } from "./account-use";

const OWNER = "owner-1",
  PERSON = "person-2";
type Row = Parameters<typeof resolveAccounts>[0]["own"][number];
const row = (
  id: string,
  name: string,
  ownerUserId: string,
  sharing: Row["sharing"] = "private",
): Row => ({
  id,
  name,
  ownerUserId,
  sharing,
  toolsMode: "all",
  allowedTools: [],
});
const lent = (r: Row, accountUse: AccountUse) => ({ ...r, accountUse });
const all = () => true;

describe("whose account a shared bot uses", () => {
  test("each_person: the person's own account, never the owner's", () => {
    const r = resolveAccounts<Row>({
      own: [row("s-person", "mail", PERSON)],
      owners: [lent(row("s-owner", "mail", OWNER), "each_person")],
      team: [],
      adjustable: all,
    });
    expect(r.bound.map((b) => [b.id, b.account.of, b.account.owner])).toEqual([
      ["s-person", "person", PERSON],
    ]);
    expect(r.missing).toEqual([]);
  });

  test("each_person with no connection: nothing is bound, and the owner's account does not stand in", () => {
    const r = resolveAccounts<Row>({
      own: [],
      owners: [lent(row("s-owner", "mail", OWNER), "each_person")],
      team: [],
      adjustable: all,
    });
    expect(r.bound).toEqual([]);
    expect(r.missing).toEqual([{ name: "mail", use: "each_person" }]);
  });

  test("owner: the owner's account for everyone, and the person's own is left out", () => {
    const r = resolveAccounts<Row>({
      own: [row("s-person", "mail", PERSON)],
      owners: [lent(row("s-owner", "mail", OWNER), "owner")],
      team: [],
      adjustable: all,
    });
    expect(r.bound.map((b) => [b.id, b.account.of, b.account.owner])).toEqual([
      ["s-owner", "owner", OWNER],
    ]);
  });

  test("owner, but the owner's own account is gone: back to the person's own, or missing", () => {
    const owners = [lent(row("s-team", "mail", "admin-9", "team"), "owner")];
    const withOwn = resolveAccounts<Row>({
      own: [row("s-person", "mail", PERSON)],
      owners,
      team: [],
      adjustable: all,
    });
    expect(withOwn.bound.map((b) => b.id)).toEqual(["s-person"]);
    const without = resolveAccounts<Row>({ own: [], owners, team: [], adjustable: all });
    expect(without.bound).toEqual([]);
    expect(without.missing).toEqual([{ name: "mail", use: "each_person" }]);
  });

  test("team: the workspace's account, with the tools the owner allowed", () => {
    const shared = row("s-team", "mail", "admin-9", "team");
    const r = resolveAccounts<Row>({
      own: [row("s-person", "mail", PERSON)],
      owners: [
        lent(
          { ...row("s-owner", "mail", OWNER), toolsMode: "selected", allowedTools: ["read"] },
          "team",
        ),
      ],
      team: [shared],
      adjustable: all,
    });
    expect(r.bound).toHaveLength(1);
    expect(r.bound[0]).toMatchObject({
      id: "s-team",
      toolsMode: "selected",
      allowedTools: ["read"],
      account: { use: "team", of: "team", owner: "team:s-team" },
    });
  });

  test("team with no shared account: missing, and neither the owner's nor the person's is used", () => {
    const r = resolveAccounts<Row>({
      own: [row("s-person", "mail", PERSON)],
      owners: [lent(row("s-owner", "mail", OWNER), "team")],
      team: [],
      adjustable: all,
    });
    expect(r.bound).toEqual([]);
    expect(r.missing).toEqual([{ name: "mail", use: "team" }]);
  });

  test("a plugin that takes no choice stays with what the person bound, whatever the owner's row says", () => {
    const r = resolveAccounts<Row>({
      own: [row("s-person", "vault", PERSON)],
      owners: [lent(row("s-owner", "vault", OWNER), "owner")],
      team: [],
      adjustable: () => false,
    });
    expect(r.bound.map((b) => [b.id, b.account.of])).toEqual([["s-person", "person"]]);
    expect(r.missing).toEqual([]);
  });

  test("with no rows of an owner (the owner's own turn, or a bot the person may not see): only the person's own", () => {
    const r = resolveAccounts<Row>({
      own: [row("s-a", "mail", OWNER), row("s-t", "drive", "admin-9", "team")],
      owners: [],
      team: [],
      adjustable: all,
    });
    expect(r.bound.map((b) => [b.id, b.account.of, b.account.owner])).toEqual([
      ["s-a", "person", OWNER],
      ["s-t", "team", "team:s-t"],
    ]);
  });

  test("the choices offered follow what exists", () => {
    expect(accountChoices({ ownBound: false, teamExists: false })).toEqual(["each_person"]);
    expect(accountChoices({ ownBound: true, teamExists: false })).toEqual(["each_person", "owner"]);
    expect(accountChoices({ ownBound: true, teamExists: true })).toEqual([
      "each_person",
      "owner",
      "team",
    ]);
  });
});

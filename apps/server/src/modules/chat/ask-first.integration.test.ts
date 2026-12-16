// The kinds of action that ask first, against a real database: the workspace setting of a kind decides what a card offers and whether
// a saved "always allow" counts, a rule given on an ordinary card never covers a card with a kind, and only an administrator (a person)
// changes the setting.
import { ACTION_KINDS, ACTION_KIND_SETTING } from "@zetta/core/action-kinds";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { cleanupTestUsers } from "../../test-support/db-cleanup";
import type { ActiveActor } from "../identity/access";
import { createSettingsService } from "../settings/service";
import { createApprovalRules } from "./approval-rules";
import { insertProposal } from "./proposals";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite =
  url && (url.endsWith("/zetta_test") || process.env.ZETTA_TEST_DB === "embedded")
    ? describe
    : describe.skip;

const OWNER = `ask-first-${uuidv7().slice(-8)}`;
const ORG_A = uuidv7();
const ORG_B = uuidv7();
const root = Object.freeze({ userId: OWNER, isAdmin: true, isRoot: true }) as ActiveActor;
const workspaceAdmin = Object.freeze({
  userId: `${OWNER}-admin`,
  isAdmin: true,
  isRoot: false,
  workspaceId: ORG_A,
}) as ActiveActor;
const member = Object.freeze({
  userId: `${OWNER}-member`,
  isAdmin: false,
  isRoot: false,
  workspaceId: ORG_A,
}) as ActiveActor;

const plugin = (tool: string, args: Record<string, unknown> = {}) => ({
  kind: "plugin",
  args: { plugin: "shop", tool, args },
});
const click = (text: string) => ({ kind: "browser", args: { action: "click_text", text } });
const card = (...calls: object[]) => ({ calls });

suite("kinds of action that ask first", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const settings = createSettingsService({ db, ttlMs: 0 });
  const rules = createApprovalRules(db, { settings });
  const chat = createChatService(db, {
    run: (async () => ({ text: "done", stopped: false })) as never,
    settingsReader: settings,
  });
  let botId = "";
  const clear = () => db.$client.query("delete from setting where key like 'askFirst%'");
  const proposal = (patch: object) => ({
    id: uuidv7(),
    botId,
    kind: "bot_action",
    patch,
  });

  beforeAll(async () => {
    await db.$client.query(
      `insert into "user" (id, name, email) values ($1, $1, $2) on conflict do nothing`,
      [OWNER, `${OWNER}@example.invalid`],
    );
    const { rows } = await db.$client.query(
      "insert into bot (owner_user_id, kind, visibility, name, slug, harness) values ($1, 'specialist', 'private', 'Buyer', $2, 'claude-code') returning id",
      [OWNER, `buyer-${uuidv7().slice(-8)}`],
    );
    botId = rows[0].id as string;
    await clear();
  });
  afterAll(async () => {
    await clear();
    await cleanupTestUsers(db, [OWNER]);
    await db.$client.end();
  });

  test("a payment asks every time by default; the other kinds let members choose", async () => {
    await clear();
    for (const kind of ACTION_KINDS)
      expect(await settings.get(ACTION_KIND_SETTING[kind])).toBe(
        kind === "pay" ? "ask_every_time" : "members_choose",
      );
    expect(await rules.answers("bot_action", card(click("Pay now")))).toEqual({
      actionKinds: ["pay"],
      answers: "once",
      askEveryTime: ["pay"],
    });
    expect(await rules.answers("bot_action", card(plugin("send_message")))).toEqual({
      actionKinds: ["send"],
      answers: "remember",
      askEveryTime: [],
    });
    // A card of no kind is as it always was.
    expect(await rules.answers("bot_action", card(click("Next")))).toEqual({
      actionKinds: [],
      answers: "remember",
      askEveryTime: [],
    });
    // "Always" on a payment card saves nothing while payments ask every time.
    expect(await rules.remember(OWNER, proposal(card(click("Pay now"))))).toBeUndefined();
    expect(
      (await db.$client.query("select 1 from approval_rule where owner_user_id = $1", [OWNER]))
        .rowCount,
    ).toBe(0);
  });

  test("ask every time: no remember options, and a saved rule of that kind waits; switching back restores it", async () => {
    await clear();
    const send = card(plugin("send_message", { to: "a@example.invalid", text: "hi" }));
    const saved = await rules.remember(OWNER, proposal(send));
    expect(saved).toMatchObject({
      kind: "bot_action",
      actionKey: "plugin!send@shop.send_message",
      label: "Run: plugin (send: shop.send_message)",
    });
    expect((await rules.match(OWNER, botId, "bot_action", send))?.id).toBe(saved!.id);

    await settings.set(root, "askFirstSend", "ask_every_time", { via: "person" });
    expect((await rules.answers("bot_action", send)).answers).toBe("once");
    expect(await rules.match(OWNER, botId, "bot_action", send)).toBeUndefined();
    expect(await rules.remember(OWNER, proposal(send))).toBeUndefined();
    // The rule is kept, not revoked.
    expect(
      (await db.$client.query("select status from approval_rule where id = $1", [saved!.id])).rows,
    ).toEqual([{ status: "active" }]);
    // A card with a send and something ordinary is a send card: the strictest kind on it decides.
    const mixed = card(plugin("update_cart"), plugin("send_message"));
    expect((await rules.answers("bot_action", mixed)).answers).toBe("once");
    // Another kind is not touched by this setting.
    expect((await rules.answers("bot_action", card(plugin("delete_item")))).answers).toBe(
      "remember",
    );

    await settings.set(root, "askFirstSend", "members_choose", { via: "person" });
    expect((await rules.answers("bot_action", send)).answers).toBe("remember");
    expect((await rules.match(OWNER, botId, "bot_action", send))?.id).toBe(saved!.id);
    await rules.revoke(OWNER, saved!.id);
  });

  test("an always given on an ordinary card does not cover a pay or a send of the same tool or site", async () => {
    await clear();
    await settings.set(root, "askFirstPay", "members_choose", { via: "person" });
    const ordinaryClick = await rules.remember(OWNER, proposal(card(click("Next"))));
    const ordinaryTool = await rules.remember(OWNER, proposal(card(plugin("update_cart"))));
    expect(ordinaryClick?.actionKey).toBe("browser");
    expect(ordinaryTool?.actionKey).toBe("plugin");
    // More ordinary work of the same kind is covered, as before.
    expect(await rules.match(OWNER, botId, "bot_action", card(click("Continue")))).toBeDefined();
    expect(await rules.match(OWNER, botId, "bot_action", card(plugin("add_item")))).toBeDefined();
    // The same site's Pay and Send buttons, and the same plugin's payment and send tools, still ask.
    for (const kinded of [
      card(click("Pay now")),
      card(click("Send")),
      card(click("Next"), click("Place order")),
      card(plugin("create_payment")),
      card(plugin("send_message")),
      card(plugin("update_cart"), plugin("delete_item")),
    ])
      expect(await rules.match(OWNER, botId, "bot_action", kinded)).toBeUndefined();
    // And the other way round: an always given on a Pay card covers that button, not ordinary clicks and not another button.
    await rules.revoke(OWNER, ordinaryClick!.id);
    const pay = await rules.remember(OWNER, proposal(card(click("Pay now"))));
    expect(pay?.actionKey).toBe("browser!pay@click:pay now");
    expect(await rules.match(OWNER, botId, "bot_action", card(click("Pay now")))).toBeDefined();
    expect(await rules.match(OWNER, botId, "bot_action", card(click("Next")))).toBeUndefined();
    expect(await rules.match(OWNER, botId, "bot_action", card(click("Buy")))).toBeUndefined();
    await rules.revoke(OWNER, pay!.id);
    await rules.revoke(OWNER, ordinaryTool!.id);
  });

  test("the cards the person sees carry the kinds and the answers they offer", async () => {
    await clear();
    const mine = async (patch: object) =>
      (
        await insertProposal(db, {
          ownerUserId: OWNER,
          kind: "bot_action",
          botId,
          proposedByBotId: botId,
          baseVersion: 0,
          patch,
          diff: [],
        })
      ).id;
    const payId = await mine(card(click("Pay now")));
    const sendId = await mine(card(plugin("send_message")));
    const plainId = await mine(card(click("Next")));
    const listed = async () => {
      const all = (await chat.listProposals(root)) as unknown as {
        id: string;
        actionKinds: string[];
        answers: string;
        askEveryTime: string[];
      }[];
      return Object.fromEntries(
        all.map((p) => [
          p.id,
          { actionKinds: p.actionKinds, answers: p.answers, askEveryTime: p.askEveryTime },
        ]),
      );
    };
    expect(await listed()).toMatchObject({
      [payId]: { actionKinds: ["pay"], answers: "once", askEveryTime: ["pay"] },
      [sendId]: { actionKinds: ["send"], answers: "remember", askEveryTime: [] },
      [plainId]: { actionKinds: [], answers: "remember", askEveryTime: [] },
    });
    await settings.set(root, "askFirstSend", "ask_every_time", { via: "person" });
    expect((await listed())[sendId]).toEqual({
      actionKinds: ["send"],
      answers: "once",
      askEveryTime: ["send"],
    });
    await db.$client.query("delete from config_proposal where owner_user_id = $1", [OWNER]);
  });

  test("a workspace's own choice counts for its work only", async () => {
    await clear();
    await settings.set(workspaceAdmin, "askFirstDelete", "ask_every_time", { via: "person" });
    const del = card(plugin("delete_item"));
    expect((await tenant.run(ORG_A, () => rules.answers("bot_action", del))).answers).toBe("once");
    expect((await tenant.run(ORG_B, () => rules.answers("bot_action", del))).answers).toBe(
      "remember",
    );
    expect(await settings.get("askFirstDelete", { organizationId: ORG_B })).toBe("members_choose");
  });

  test("only an administrator changes the setting, for their own workspace, and never a bot", async () => {
    await clear();
    for (const kind of ACTION_KINDS) {
      const key = ACTION_KIND_SETTING[kind];
      await expect(
        settings.set(member, key, "members_choose", { via: "person" }),
      ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(settings.unset(member, key, { via: "person" })).rejects.toMatchObject({
        code: "ACCESS_DENIED",
      });
      // A bot never decides when it has to ask, whoever it works for.
      await expect(settings.set(root, key, "members_choose", { via: "bot" })).rejects.toMatchObject(
        { code: "SENSITIVE" },
      );
      await expect(settings.unset(workspaceAdmin, key, { via: "bot" })).rejects.toMatchObject({
        code: "SENSITIVE",
      });
    }
    expect(await settings.get("askFirstPay", { organizationId: ORG_A })).toBe("ask_every_time");
    await expect(
      settings.set(workspaceAdmin, "askFirstPay", "members_choose", {
        via: "person",
        organizationId: ORG_B,
      }),
    ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    await settings.set(workspaceAdmin, "askFirstPay", "members_choose", { via: "person" });
    expect(await settings.get("askFirstPay", { organizationId: ORG_A })).toBe("members_choose");
    expect(await settings.get("askFirstPay", { organizationId: ORG_B })).toBe("ask_every_time");
    await expect(
      settings.set(workspaceAdmin, "askFirstPay", "sometimes", { via: "person" }),
    ).rejects.toMatchObject({ code: "INVALID" });
  });
});

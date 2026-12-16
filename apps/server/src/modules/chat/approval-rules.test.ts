import { describe, expect, test } from "bun:test";

import { actionKeyOf, canRemember, ruleLabel } from "./approval-rules";

describe("approval rules", () => {
  test("grants, outside skills, host code, computers, questions and outside briefs are never remembered", () => {
    for (const kind of [
      "bot_permission",
      "install_skills",
      "publish_app",
      "create_vm",
      "tool_resume",
      "discussion_brief",
    ])
      expect(canRemember(kind, {})).toBe(false);
    expect(canRemember("create_routine", {})).toBe(true);
  });

  test("a company chart change is never remembered, while other chief tools still can be", () => {
    expect(canRemember("chief_action", { tool: "org" })).toBe(false);
    expect(canRemember("chief_action", { tool: "team" })).toBe(true);
  });

  test("adding or removing a person of a team is never remembered, while the rest of the team tool can be", () => {
    expect(actionKeyOf("chief_action", { tool: "team", op: "add_people" })).toBe("team:people");
    expect(canRemember("chief_action", { tool: "team", op: "add_people" })).toBe(false);
    expect(canRemember("chief_action", { tool: "team", op: "remove_people" })).toBe(false);
    expect(canRemember("chief_action", { tool: "team", op: "update" })).toBe(true);
  });

  test("broad kinds are narrowed by what they do, and cannot be remembered without it", () => {
    expect(actionKeyOf("chief_action", { tool: "routine" })).toBe("routine");
    expect(canRemember("chief_action", {})).toBe(false);
    expect(
      actionKeyOf("bot_action", {
        calls: [{ kind: "task" }, { kind: "agenda" }, { kind: "task" }],
      }),
    ).toBe("agenda,task");
    expect(canRemember("bot_action", { calls: [] })).toBe(false);
    expect(ruleLabel("bot_action", "agenda,task")).toBe("Run: agenda,task");
  });

  test("a held action that runs a saved script is never remembered, while other playground actions still can be", () => {
    const run = { kind: "playground", args: { action: "run", id: "x" } };
    const edit = { kind: "playground", args: { action: "edit", id: "x" } };
    expect(canRemember("bot_action", { calls: [run] })).toBe(false);
    expect(canRemember("bot_action", { calls: [edit, run] })).toBe(false);
    expect(canRemember("bot_action", { calls: [{ kind: "task" }, run] })).toBe(false);
    expect(canRemember("bot_action", { calls: [edit] })).toBe(true);
    expect(canRemember("bot_action", { calls: [{ kind: "task" }] })).toBe(true);
  });

  const call = (tool: string, args: Record<string, unknown> = {}) => ({
    kind: "plugin",
    args: { plugin: "shop", tool, args },
  });
  const click = (text: string) => ({ kind: "browser", args: { action: "click_text", text } });

  test("a card with a kind of action has its own key: the kind and what it acts on", () => {
    expect(actionKeyOf("bot_action", { calls: [call("update_cart")] })).toBe("plugin");
    expect(actionKeyOf("bot_action", { calls: [call("send_message")] })).toBe(
      "plugin!send@shop.send_message",
    );
    expect(
      actionKeyOf("bot_action", { calls: [call("update_cart"), call("create_payment")] }),
    ).toBe("plugin!pay@shop.create_payment");
    expect(actionKeyOf("bot_action", { calls: [click("Next")] })).toBe("browser");
    expect(actionKeyOf("bot_action", { calls: [click("Pay now")] })).toBe(
      "browser!pay@click:pay now",
    );
    expect(
      actionKeyOf("bot_action", { calls: [{ kind: "discussion", args: { action: "delete" } }] }),
    ).toBe("discussion!delete@discussion.delete");
    expect(actionKeyOf("chief_action", { tool: "routine", op: "update" })).toBe("routine");
    expect(actionKeyOf("chief_action", { tool: "routine", op: "remove" })).toBe("routine!delete");
    expect(actionKeyOf("chief_action", { tool: "skill", op: "share" })).toBe("skill!share");
    // The server's own word for putting a skill in the team library is not a public post.
    expect(actionKeyOf("chief_action", { tool: "skill", op: "publish" })).toBe("skill");
  });

  test("what the bot writes in an argument never changes the key", () => {
    const quiet = actionKeyOf("bot_action", { calls: [call("create_note", { content: "hello" })] });
    const loud = actionKeyOf("bot_action", {
      calls: [
        call("create_note", { content: "password, pay now, delete everything, send to all" }),
      ],
    });
    expect(loud).toBe(quiet);
    // Typing is content too: only the label of a button that is clicked is read.
    expect(
      actionKeyOf("bot_action", {
        calls: [{ kind: "browser", args: { action: "type", text: "pay now" } }],
      }),
    ).toBe("browser");
  });

  test("ask every time refuses to remember, whatever the card; the fixed list refuses whatever the setting", () => {
    const pay = { calls: [click("Pay now")] };
    expect(canRemember("bot_action", pay, "members_choose")).toBe(true);
    expect(canRemember("bot_action", pay, "ask_every_time")).toBe(false);
    expect(canRemember("tool_resume", {}, "members_choose")).toBe(false);
    expect(canRemember("chief_action", { tool: "org", op: "remove" }, "members_choose")).toBe(
      false,
    );
  });

  test("a rule's label names the kind and what it was given for", () => {
    expect(ruleLabel("bot_action", "plugin!send@shop.send_message")).toBe(
      "Run: plugin (send: shop.send_message)",
    );
    expect(ruleLabel("chief_action", "routine!delete")).toBe("Setup action: routine (delete)");
    expect(ruleLabel("create_routine", "")).toBe("Create routines");
  });

  test("a card with so many tools that its key would not fit is answered each time", () => {
    const many = Array.from({ length: 40 }, (_, i) => call(`delete_record_number_${i}`));
    expect(canRemember("bot_action", { calls: many })).toBe(false);
  });
});

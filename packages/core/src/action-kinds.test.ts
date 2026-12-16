import { describe, expect, test } from "bun:test";

import {
  ACTION_KINDS,
  ACTION_KIND_DEFAULT,
  ACTION_KIND_SETTING,
  classifyAction,
  mayRemember,
  sortKinds,
  strictestPolicy,
  type ActionFacts,
  type ActionKind,
} from "./action-kinds";
import { SETTINGS, isPersonOnlySetting, settingDefault } from "./settings";

const table = (kind: ActionKind | undefined, rows: ActionFacts[]) =>
  test.each(rows.map((facts) => [JSON.stringify(facts), facts] as const))(
    `${kind ?? "no kind"}: %s`,
    (_name, facts) => {
      expect(classifyAction(facts)).toBe(kind);
    },
  );

describe("the kind of an action, from the tool's name", () => {
  table("delete", [
    { tool: "delete_message" },
    { tool: "removeLabel" },
    { tool: "trash-file" },
    { tool: "GMAIL_DELETE_DRAFT" },
    { tool: "events.delete" },
    { tool: "purge_queue" },
  ]);
  table("send", [
    { tool: "send_email" },
    { tool: "sendMessage" },
    { tool: "reply_to_thread" },
    { tool: "forward_message" },
    { tool: "post_message" },
    { tool: "send_sms" },
  ]);
  table("share", [
    { tool: "share_file" },
    { tool: "invite_member" },
    { tool: "add_collaborator" },
    { tool: "add_user_to_channel" },
    { tool: "create_shared_link", argNames: ["permission"] },
    { tool: "make_public" },
    { tool: "grant_access" },
  ]);
  table("post", [
    { tool: "create_post" },
    { tool: "publish_article" },
    { tool: "tweet" },
    { tool: "add_comment" },
  ]);
  table("pay", [
    { tool: "create_payment" },
    { tool: "purchase_domain" },
    { tool: "buy_credits" },
    { tool: "refund_charge" },
    { tool: "transfer_funds" },
    { tool: "upgrade_plan" },
    { tool: "update_subscription" },
    { tool: "send_money" },
  ]);
  table("credentials", [
    { tool: "change_password" },
    { tool: "create_api_key" },
    { tool: "rotate_secret" },
    { tool: "enable_two_factor" },
    { tool: "update_security_settings" },
    { tool: "reset_2fa" },
    { tool: "add_ssh_key" },
  ]);
});

describe("the kind of an action, from the names of its arguments", () => {
  table("send", [
    { tool: "gmail_create", argNames: ["to", "subject", "body"] },
    { tool: "message", argNames: ["recipients", "text"] },
    { tool: "compose", argNames: ["cc", "html"] },
  ]);
  table("pay", [
    { tool: "create_order", argNames: ["amount", "currency"] },
    { tool: "submit", argNames: ["payment_method"] },
    { tool: "submit", argNames: ["cardNumber", "cvv"] },
  ]);
  table("credentials", [
    { tool: "update_account", argNames: ["new_password"] },
    { tool: "configure", argNames: ["apiKey"] },
  ]);
  table("share", [
    { tool: "update_document", argNames: ["collaborators"] },
    { tool: "create_event", argNames: ["title", "invitees"] },
  ]);
  table(undefined, [
    // `to` alone is where a conversion or a move goes.
    { tool: "translate", argNames: ["text", "to"] },
    { tool: "move_file", argNames: ["from", "to"] },
    // A draft is kept, not sent.
    { tool: "create_draft", argNames: ["to", "subject", "body"] },
    { tool: "create_event", argNames: ["title", "start", "end"] },
  ]);
});

describe("what the tool says about itself", () => {
  test("a tool marked destructive deletes, whatever its name", () => {
    expect(classifyAction({ tool: "cleanup", destructive: "yes" })).toBe("delete");
    expect(classifyAction({ tool: "get_and_clear", destructive: "yes" })).toBe("delete");
    expect(classifyAction({ tool: "cleanup", destructive: "no" })).toBeUndefined();
  });
  test("a tool marked as one that sends is a send, whatever its name", () => {
    expect(classifyAction({ tool: "deliver", effect: "send" })).toBe("send");
  });
  test("a tool marked as one that only reads has no kind, whatever its name", () => {
    for (const tool of ["delete_preview", "send_test", "payment_status", "password_policy"])
      expect(classifyAction({ tool, effect: "read" })).toBeUndefined();
  });
  test("a name that starts with a reading word has no kind when the tool says nothing", () => {
    for (const tool of ["list_payments", "get_password_policy", "search_deleted", "find_shared"])
      expect(classifyAction({ tool })).toBeUndefined();
    // The tool says it writes: the name is read in full.
    expect(classifyAction({ tool: "get_and_delete", effect: "write" })).toBe("delete");
  });
});

describe("when a name fits several kinds, the one hardest to take back wins", () => {
  test("pay, then credentials, delete, share, post, send", () => {
    expect(classifyAction({ tool: "send_payment" })).toBe("pay");
    expect(classifyAction({ tool: "delete_payment_method" })).toBe("pay");
    expect(classifyAction({ tool: "delete_api_key" })).toBe("credentials");
    expect(classifyAction({ tool: "send_password_reset" })).toBe("credentials");
    expect(classifyAction({ tool: "remove_collaborator" })).toBe("delete");
    expect(classifyAction({ tool: "delete_post" })).toBe("delete");
    expect(classifyAction({ tool: "share_post" })).toBe("share");
  });
});

describe("the text the bot writes never decides", () => {
  test("the classifier takes names of arguments only, so a value has nowhere to come in", () => {
    // The facts have no field for a value: these are what the server passes for a note whose text is about passwords and payments.
    expect(classifyAction({ tool: "create_note", argNames: ["title", "content"] })).toBeUndefined();
    expect(classifyAction({ tool: "save_draft", argNames: ["subject", "body"] })).toBeUndefined();
    expect(classifyAction({ tool: "update_page", argNames: ["text"] })).toBeUndefined();
  });
});

describe("unknown stays unknown", () => {
  table(undefined, [
    {},
    { tool: "" },
    { tool: "create_issue" },
    { tool: "update_event", effect: "write" },
    { tool: "run_query" },
    { tool: "http_post" },
    { tool: "create_webhook" },
    { tool: "start_timer" },
    { tool: "keyboard" },
  ]);
});

describe("computer use: the label of the button", () => {
  test.each([
    ["Pay now", "pay"],
    ["Place order", "pay"],
    ["Finalizar compra", "pay"],
    ["Comprar", "pay"],
    ["Delete account", "delete"],
    ["Excluir", "delete"],
    ["Send", "send"],
    ["Enviar", "send"],
    ["Share", "share"],
    ["Compartilhar", "share"],
    ["Publish", "post"],
    ["Change password", "credentials"],
    ["Next", undefined],
    ["Sign in", undefined],
    ["Order history", undefined],
  ] as const)("%s", (label, kind) => {
    expect(classifyAction({ label })).toBe(kind as ActionKind | undefined);
  });
  test("only the start of a long text is read as a label", () => {
    expect(
      classifyAction({ label: "Read the article about how people learn to cook and then pay" }),
    ).toBeUndefined();
  });
});

describe("kinds on a card and their settings", () => {
  test("each kind once, in the fixed order", () => {
    expect(sortKinds(["pay", undefined, "send", "pay"])).toEqual(["send", "pay"]);
    expect(sortKinds([undefined])).toEqual([]);
  });
  test("one setting per kind: a choice of the two policies, for a workspace, that only a person changes", () => {
    expect(ACTION_KINDS).toHaveLength(6);
    for (const kind of ACTION_KINDS) {
      const key = ACTION_KIND_SETTING[kind];
      const def = SETTINGS[key];
      expect(def.type).toBe("choice");
      expect([...def.options]).toEqual(["members_choose", "ask_every_time"]);
      expect(def.scope).toBe("organization");
      expect(def.group).toBe("approvals");
      expect(isPersonOnlySetting(key)).toBe(true);
      expect(settingDefault(key)).toBe(ACTION_KIND_DEFAULT[kind]);
    }
  });
  test("a payment asks every time by default; the other kinds are as they were", () => {
    expect(settingDefault("askFirstPay")).toBe("ask_every_time");
    for (const kind of ACTION_KINDS.filter((k) => k !== "pay"))
      expect(settingDefault(ACTION_KIND_SETTING[kind])).toBe("members_choose");
  });
  test("the strictest policy of a card counts, and the never-remembered list is not loosened by a setting", () => {
    expect(strictestPolicy([])).toBe("members_choose");
    expect(strictestPolicy(["members_choose", "ask_every_time"])).toBe("ask_every_time");
    expect(mayRemember("remembered", "members_choose")).toBe(true);
    expect(mayRemember("remembered", "ask_every_time")).toBe(false);
    expect(mayRemember("never", "members_choose")).toBe(false);
  });
});

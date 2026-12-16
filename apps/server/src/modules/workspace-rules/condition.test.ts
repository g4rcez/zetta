import { describe, expect, test } from "bun:test";
import { RULE_TOOLS, UNKNOWN } from "@zetta/core/workspace-rules";

import { toolSchemas } from "../chat/tools";
import { readCondition, ruleInput } from "./condition";
import { commandPrograms, callFacts, recipientDomains, urlFacts } from "./facts";
import { runStarter } from "./chat-gate";

const ok = (condition: unknown, effect = "forbid") =>
  ruleInput.safeParse({ effect, description: "No sends from routines", condition }).success;

describe("a rule's condition when it is saved", () => {
  test("valid conditions save", () => {
    expect(ok({ fact: "action_kind", op: "equals", value: "send" })).toBe(true);
    expect(ok({ fact: "started_by", op: "in", value: ["routine", "trigger"] })).toBe(true);
    expect(ok({ fact: "web_host", op: "matches_glob", value: "*.bank.example" })).toBe(true);
    expect(
      ok({
        all: [
          { fact: "tool", op: "equals", value: "plugin" },
          { not: { fact: "recipient_domain", op: "ends_with", value: "example.invalid" } },
        ],
      }),
    ).toBe(true);
    expect(
      ok({ fact: "bot", op: "equals", value: "0192f3a0-0000-7000-8000-00000000000a" }, "ask"),
    ).toBe(true);
  });

  test("an unknown fact, operator or effect is refused", () => {
    expect(ok({ fact: "password", op: "equals", value: "x" })).toBe(false);
    expect(ok({ fact: "tool", op: "regex", value: ".*" })).toBe(false);
    expect(ok({ fact: "tool", op: "equals", value: "plugin" }, "allow")).toBe(false);
  });

  test("an operator that does not fit the fact, or the wrong shape of value, is refused", () => {
    // A choice is equal to one of its values, never a pattern.
    expect(ok({ fact: "tool", op: "matches_glob", value: "plug*" })).toBe(false);
    expect(ok({ fact: "tool", op: "equals", value: "teleport" })).toBe(false);
    expect(ok({ fact: "started_by", op: "in", value: ["routine", "cron"] })).toBe(false);
    expect(ok({ fact: "web_host", op: "in", value: "a.example" })).toBe(false);
    expect(ok({ fact: "web_host", op: "equals", value: ["a.example"] })).toBe(false);
    expect(ok({ fact: "web_host", op: "equals", value: "" })).toBe(false);
  });

  test("extra keys, empty groups, too deep or too many comparisons are refused", () => {
    expect(ok({ fact: "tool", op: "equals", value: "plugin", code: "1" })).toBe(false);
    expect(ok({ all: [] })).toBe(false);
    const leaf = { fact: "tool", op: "equals", value: "plugin" };
    expect(ok({ not: { not: { not: { not: leaf } } } })).toBe(false);
    expect(ok({ any: Array.from({ length: 21 }, () => leaf) })).toBe(false);
    expect(
      ok({
        any: [
          { all: Array.from({ length: 11 }, () => leaf) },
          { all: Array.from({ length: 10 }, () => leaf) },
        ],
      }),
    ).toBe(false);
  });

  test("a description is required and bounded", () => {
    const c = { fact: "tool", op: "equals", value: "plugin" };
    expect(ruleInput.safeParse({ effect: "ask", description: " ", condition: c }).success).toBe(
      false,
    );
    expect(
      ruleInput.safeParse({ effect: "ask", description: "x".repeat(301), condition: c }).success,
    ).toBe(false);
  });

  test("a stored condition that no longer reads comes back undefined", () => {
    expect(readCondition({ fact: "tool", op: "equals", value: "plugin" })).toBeDefined();
    expect(readCondition({ fact: "gone", op: "equals", value: "x" })).toBeUndefined();
    expect(readCondition("not a rule")).toBeUndefined();
  });
});

describe("facts of an action", () => {
  test("the tools a rule can name are the kinds of block the server knows, plus the computer, the engine's own and web", () => {
    expect(new Set<string>(RULE_TOOLS)).toEqual(
      new Set<string>([
        ...Object.keys(toolSchemas),
        "computer",
        "shell",
        "file_read",
        "file_write",
        "web",
      ]),
    );
  });

  test("programs of a shell command", () => {
    expect(commandPrograms("ls -la /tmp")).toEqual(["ls"]);
    expect(commandPrograms("make build 2>&1 &> out.log")).toEqual(["make"]);
    expect(commandPrograms("FOO=1 sudo -E /usr/bin/curl x | grep y && rm -rf z")).toEqual([
      "curl",
      "grep",
      "rm",
    ]);
    expect(commandPrograms("echo $(whoami)")).toBe(UNKNOWN);
    expect(commandPrograms("`id`")).toBe(UNKNOWN);
    expect(commandPrograms("$CMD arg")).toBe(UNKNOWN);
    expect(commandPrograms("eval rm")).toBe(UNKNOWN);
  });

  test("hosts and recipient domains", () => {
    expect(urlFacts("https://Api.Example.com:8443/x?y=1")).toEqual({
      web_host: "api.example.com",
      web_url: "https://api.example.com:8443/x?y=1",
    });
    expect(urlFacts("not a url").web_host).toBe(UNKNOWN);
    expect(recipientDomains({ to: "a@Example.invalid", cc: ["b@other.test"] })).toEqual([
      "example.invalid",
      "other.test",
    ]);
    expect(recipientDomains({ chat: "5511900000000" })).toBeUndefined();
    expect(recipientDomains({ to: "someone@" })).toEqual([]);
    expect(recipientDomains({ text: "hi" })).toBeUndefined();
  });

  test("a chat call's facts", () => {
    const run = { botId: "b1", personId: "p1", startedBy: "routine" as const };
    expect(
      callFacts(
        {
          kind: "plugin",
          args: {
            plugin: "mail",
            tool: "send_email",
            args: { to: "x@example.invalid", subject: "s", body: "b" },
          },
        },
        run,
      ),
    ).toEqual({
      tool: "plugin",
      action_kind: "send",
      bot: "b1",
      person: "p1",
      started_by: "routine",
      plugin: "mail",
      plugin_tool: "send_email",
      recipient_domain: ["example.invalid"],
    });
    expect(
      callFacts({ kind: "browser", args: { action: "open", url: "https://x.example/a" } }, run),
    ).toMatchObject({
      web_host: "x.example",
    });
    expect(
      callFacts({ kind: "browser", args: { action: "click_text", text: "Next" } }, run).web_host,
    ).toBe(UNKNOWN);
    expect(
      callFacts(
        { kind: "machine", args: { action: "run", machine: "m", command: "rm -rf /" } },
        run,
      ).command,
    ).toEqual(["rm"]);
    expect(
      callFacts(
        {
          kind: "machine",
          args: { action: "get", machine: "m", remote: "/etc/passwd", local: "p" },
        },
        run,
      ).file_path,
    ).toBe("/etc/passwd");
    // A tool that runs another: the inner tool is the fact.
    expect(
      callFacts(
        {
          kind: "plugin",
          args: {
            plugin: "apps",
            tool: "apps_call",
            args: { path: "apps.crm.delete_contact", input: {} },
          },
        },
        run,
      ).plugin_tool,
    ).toBe("apps.crm.delete_contact");
  });

  test("what started a run", () => {
    expect(runStarter({ policy: "inbound", startedBy: "server" })).toBe("inbound");
    expect(runStarter({ policy: "default", startedFrom: "routine", startedBy: "server" })).toBe(
      "routine",
    );
    expect(runStarter({ policy: "default", loopId: "l" })).toBe("loop");
    expect(runStarter({ policy: "default", discussionId: "d" })).toBe("bot");
    expect(runStarter({ policy: "default", startedBy: "user_message" })).toBe("person");
    expect(runStarter({ policy: "default", by: "command" })).toBe("person");
    expect(runStarter({ policy: "default", startedBy: "server" })).toBe("system");
    expect(runStarter(undefined)).toBe("system");
  });
});

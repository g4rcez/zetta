import { describe, expect, test } from "bun:test";
import { appLinkBlock, parseTools, toolPreamble } from "./tools";

describe("toolPreamble", () => {
  test("computer tools are only described when the owner enabled them", () => {
    expect(toolPreamble("off")).not.toContain("zetta:browser");
    expect(toolPreamble()).not.toContain("zetta:desktop");
    expect(toolPreamble("browser")).toContain("zetta:browser");
    expect(toolPreamble("browser")).toContain("zetta:handoff");
    expect(toolPreamble("browser")).not.toContain("zetta:desktop");
    expect(toolPreamble("desktop")).toContain("zetta:desktop");
  });
  test("a bot knows which browser is which, and is steered to the user's own computer when fetching is blocked", () => {
    expect(toolPreamble("browser")).toContain(
      "a separate browser on the Zetta server, with none of the user's sign-ins",
    );
    const desktop = toolPreamble("desktop");
    expect(desktop).toContain("the browser inside the user's own computer (a VM)");
    expect(desktop).toContain(
      "when WebFetch, curl or zetta:browser are blocked: a blocked fetch is not a reason to stop",
    );
    expect(desktop).toContain("send navigate and read together in one reply");
    expect(desktop).toContain(
      "If a site needs a sign-in or shows a CAPTCHA, the computer works: say what you see, try another address of the same source once",
    );
    expect(desktop).toContain(
      "If the read shows about:blank or an old page, read once more before you report a failure",
    );
    expect(desktop).toContain(
      "never start, stop or control a computer with shell tools (utmctl, docker, podman, VNC)",
    );
  });
  test("every bot is told to pick the method itself", () => {
    expect(toolPreamble("off")).toContain("Never ask the user to choose a method");
    expect(toolPreamble("desktop", true, true)).toContain("Pick it yourself");
  });
  test("every bot asks the user with a card, and the block stays in the reply for the chat to draw", () => {
    for (const preamble of [toolPreamble("off", false, false), toolPreamble("off", false, true)])
      expect(preamble).toContain("zetta:ask");
    const reply = 'One thing.\n```zetta:ask\n{"questions":[{"question":"Which day?"}]}\n```';
    expect(parseTools(reply)).toMatchObject({ text: reply, calls: [], rejected: [] });
  });
  test("every bot is told to split long work into small tasks and report each one", () => {
    expect(toolPreamble("off")).toContain("Split work of more than 2 steps into small tasks");
    expect(toolPreamble("desktop", true)).toContain(
      "send its tool block in your reply so the user sees the action",
    );
  });
  test("code access is only described when the owner enabled it", () => {
    expect(toolPreamble("off")).not.toContain("Code access");
    expect(toolPreamble("off", true)).toContain("git clone");
    expect(toolPreamble("browser", true)).toContain("zetta:browser");
    expect(toolPreamble("browser", true)).toContain("Code access");
  });
});

describe("zetta:plan", () => {
  const fence = (body: string) => "```zetta:plan\n" + body + "\n```";
  test("every bot is told how to announce a checklist", () => {
    expect(toolPreamble("off")).toContain("zetta:plan");
  });
  test("a plan is not a call: it is removed from the text and defaults each status to pending", () => {
    const r = parseTools(
      "Starting.\n" +
        fence('{"steps":[{"id":"1","title":"Read","status":"active"},{"id":"2","title":"Chart"}]}'),
    );
    expect(r.calls).toEqual([]);
    expect(r.rejected).toEqual([]);
    expect(r.text).toBe("Starting.");
    expect(r.plan).toEqual([
      { id: "1", title: "Read", status: "active" },
      { id: "2", title: "Chart", status: "pending" },
    ]);
  });
  test("the last plan block of a reply wins", () => {
    const r = parseTools(
      fence('{"steps":[{"id":"1","title":"Old"}]}') +
        "\n" +
        fence('{"steps":[{"id":"1","title":"New","status":"done"}]}'),
    );
    expect(r.plan).toEqual([{ id: "1", title: "New", status: "done" }]);
  });
  test.each([
    ["empty", '{"steps":[]}'],
    ["not JSON", "not json"],
    ["unknown status", '{"steps":[{"id":"1","title":"X","status":"started"}]}'],
  ])("a %s plan is dropped without a rejection", (_name, body) => {
    const r = parseTools("Hi\n" + fence(body));
    expect(r.plan).toBeUndefined();
    expect(r.rejected).toEqual([]);
    expect(r.text).toBe("Hi");
  });
  test("a plan does not count toward the eight-block limit", () => {
    const remember = '```zetta:memory\n{"action":"search","query":"x"}\n```\n';
    const r = parseTools(remember.repeat(8) + fence('{"steps":[{"id":"1","title":"Only"}]}'));
    expect(r.calls).toHaveLength(8);
    expect(r.rejected).toEqual([]);
    expect(r.plan).toEqual([{ id: "1", title: "Only", status: "pending" }]);
  });
});

describe("escalation", () => {
  test("a bot that is not the chief is taught to escalate instead of asking the user", () => {
    expect(toolPreamble("off")).toContain("what blocks you");
    expect(toolPreamble("desktop", true)).toContain("what blocks you");
    expect(toolPreamble("off", true, true)).not.toContain("what blocks you");
  });
  test("escalate parses with a problem and what was tried, and rejects extra fields", () => {
    const ok = parseTools(
      '```zetta:escalate\n{"problem":"Reddit blocks fetches","tried":"WebFetch"}\n```',
    );
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0]!.kind).toBe("escalate");
    expect(
      parseTools('```zetta:escalate\n{"problem":"x","tried":"y","ask":"user"}\n```').calls,
    ).toHaveLength(0);
  });
});

describe("chief tools", () => {
  test("only the chief is taught how to edit other bots' permissions", () => {
    expect(toolPreamble("off", true)).not.toContain("zetta:bot_claude");
    expect(toolPreamble("off", true, true)).toContain("zetta:bot_claude");
    expect(toolPreamble("off", false, true).endsWith("Only use a tool when it is needed.")).toBe(
      true,
    );
  });
  test("bot_claude parses with rules and rejects unknown fields", () => {
    const ok = parseTools(
      '```zetta:bot_claude\n{"bot":"components","allow":["Bash(gh pr create:*)"]}\n```',
    );
    expect(ok.calls).toHaveLength(1);
    expect(ok.calls[0]!.kind).toBe("bot_claude");
    expect(parseTools('```zetta:bot_claude\n{"bot":"x","nope":1}\n```').calls).toHaveLength(0);
  });
  test("artifact needs exactly one of path or content", () => {
    expect(toolPreamble()).toContain("zetta:artifact");
    const path = parseTools('```zetta:artifact\n{"title":"Sales","path":"out/sales.html"}\n```');
    expect(path.calls).toHaveLength(1);
    expect(path.calls[0]!.kind).toBe("artifact");
    expect(
      parseTools('```zetta:artifact\n{"title":"Note","content":"hello"}\n```').calls,
    ).toHaveLength(1);
    expect(
      parseTools('```zetta:artifact\n{"title":"Both","path":"a","content":"b"}\n```').calls,
    ).toHaveLength(0);
    expect(parseTools('```zetta:artifact\n{"title":"None"}\n```').calls).toHaveLength(0);
  });
  test("a dropped block is reported with its reason instead of vanishing", () => {
    expect(
      parseTools('```zetta:artifact\n{"title":"Odd","content":"x","format":"html"}\n```').rejected,
    ).toEqual([{ kind: "artifact", title: "Odd", reason: 'Unrecognized key: "format"' }]);
    expect(parseTools('```zetta:artifact\n{"title":"None"}\n```').rejected).toEqual([
      { kind: "artifact", title: "None", reason: "give exactly one of path or content" },
    ]);
    expect(parseTools("```zetta:artifact\n{not json\n```").rejected).toEqual([
      { kind: "artifact", reason: "the block is not valid JSON" },
    ]);
    const nine = Array.from(
      { length: 9 },
      (_, i) => `\`\`\`zetta:artifact\n{"title":"A${i}","content":"x"}\n\`\`\``,
    ).join("\n");
    const r = parseTools(nine);
    expect(r.calls).toHaveLength(8);
    expect(r.rejected).toEqual([
      {
        kind: "artifact",
        title: "A8",
        reason: "over the 8-block limit for one reply; send it in your next reply",
      },
    ]);
  });
  test("zetta:memory is the memory tool; zetta:wiki still works as its old name", () => {
    const call = '{"action":"search","query":"tea"}';
    expect(parseTools("```zetta:memory\n" + call + "\n```").calls).toHaveLength(1);
    expect(parseTools("```zetta:wiki\n" + call + "\n```").calls).toHaveLength(1);
    // A refused block is reported under the new name, also when the bot used the old one.
    expect(parseTools("```zetta:wiki\nnot json\n```").rejected).toEqual([
      { kind: "memory", reason: "the block is not valid JSON" },
    ]);
  });
  test("memory accepts the graph fields and never lets a bot publish", () => {
    const memory = (json: string) => parseTools("```zetta:memory\n" + json + "\n```").calls;
    expect(
      memory(
        '{"action":"write","slug":"close-month","title":"Close the month","content":"1. pull 2. sum","howto":"month end","tags":["instruction"],"type":"teams","teams":["0192f5a0-7b1c-7000-8000-000000000001"],"score":80}',
      ),
    ).toHaveLength(1);
    expect(memory('{"action":"links","slug":"close-month","depth":2}')).toHaveLength(1);
    expect(memory('{"action":"archive","slug":"close-month"}')).toHaveLength(1);
    // `all` publishes to every member: only a person does that. Out-of-range score, depth and old field names are refused.
    expect(
      memory('{"action":"write","slug":"a","title":"A","content":"x","type":"all"}'),
    ).toHaveLength(0);
    expect(
      memory('{"action":"write","slug":"a","title":"A","content":"x","score":101}'),
    ).toHaveLength(0);
    expect(memory('{"action":"links","slug":"a","depth":3}')).toHaveLength(0);
    expect(memory('{"action":"write","slug":"a","title":"A","body":"x"}')).toHaveLength(0);
  });
  test("the old instruction block is not a tool any more", () => {
    expect(
      parseTools('```zetta:instruction\n{"title":"Report","body":"1. pull 2. sum"}\n```').calls,
    ).toHaveLength(0);
  });
});

describe("rich answers", () => {
  test("every bot is taught the zetta:ui block, and it is not parsed as a tool", () => {
    expect(toolPreamble("off")).toContain("```zetta:ui");
    expect(toolPreamble("desktop", true)).toContain("- Table ");
    expect(toolPreamble("off").endsWith("Only use a tool when it is needed.")).toBe(true);
    const reply = 'See:\n```zetta:ui\n{"op":"add","path":"/root","value":"a"}\n```';
    expect(parseTools(reply)).toEqual({ calls: [], text: reply, rejected: [] });
  });
});

describe("chief creation tools", () => {
  test("only the chief is told to create bots and teams itself", () => {
    expect(toolPreamble("off", false, true)).toContain("zetta:create_team");
    expect(toolPreamble("off", false, true)).toContain("zetta:create_bot");
    expect(toolPreamble("off")).not.toContain("zetta:create_team");
  });
  test("only the chief is told about add_to_team", () => {
    expect(toolPreamble("off", false, true)).toContain("zetta:add_to_team");
    expect(toolPreamble("off")).not.toContain("zetta:add_to_team");
  });
  test("add_to_team needs a team and at least one member", () => {
    expect(
      parseTools('```zetta:add_to_team\n{"team":"devs","members":[{"bot":"Coder"}]}\n```').calls,
    ).toEqual([
      { kind: "add_to_team", args: { team: "devs", members: [{ bot: "Coder", role: "" }] } },
    ]);
    expect(parseTools('```zetta:add_to_team\n{"team":"devs","members":[]}\n```').calls).toEqual([]);
  });
  test("the chief's prompt carries the manager playbook, and it stays short", () => {
    const chief = toolPreamble("off", false, true);
    for (const needed of ["zetta:next_wave", "open_room", "Ask at most 3 short questions"])
      expect(chief).toContain(needed);
    expect(chief).not.toContain("asks for a new bot or a team, create it yourself");
    // A playbook that grows creeps into every Chief turn: raise this limit on purpose, not by accident.
    // Raised from 30_000 to 30_500 on purpose: the memory-as-database guidance (list, append, ~600 characters) is read by every bot.
    // Raised from 30_500 to 31_100 on purpose: task plans and follow-up (subtasks, progress, checkAt, ~650 characters) are read by every bot.
    // Raised from 31_100 to 31_400 on purpose: the Chart component of the zetta:ui catalog (one ~300 character line) is read by every bot.
    // Raised from 31_400 to 31_700 on purpose: the zetta:app line (a guide action returns the full reference, ~300 characters) is read by every bot.
    // Raised from 31_700 to 31_800 on purpose: how a bot points at an app with a zetta:app.linkto card (~120 characters) is read by every bot.
    // Raised from 31_800 to 31_900 on purpose: the bot access flags ([suggest only], [read only], ~100 characters) are read by every bot.
    // Raised from 31_900 to 32_400 on purpose: the zetta:import_bot line (~380 characters) and the weekdays option of zetta:routine (~75) are read by every Chief turn.
    // Raised to 32_950 on purpose (2026-11-10): zetta:my_routine (~480) lets every bot, not only the Chief, control its own routines.
    // Raised from 32_950 to 33_450 on purpose (2026-11-15): the zetta:org line (~450) lets the Chief draw the company chart for an administrator.
    // Raised from 33_450 to 33_700 on purpose (2026-11-15): zetta:org update, index moves and unit/description on add_seat (~210).
    // Raised from 33_700 to 33_900 on purpose (2026-11-15): zetta:team get and add_people/remove_people (~150).
    // Raised from 33_900 to 34_200 on purpose (2026-11-15): zetta:preferences navMode/steerMode/theme/primaryColor/widths/roomOrder and profile name (~250).
    // Raised from 34_200 to 34_500 on purpose (2026-11-15): zetta:workflow get/update and zetta:routine get and trigger actions (~130).
    // Raised from 34_500 to 35_100 on purpose (2026-11-15): the zetta:project line (~700) lets the Chief manage the user's projects.
    // Raised from 35_100 to 35_400 on purpose (2026-11-15): zetta:bot stats, history and restore (~110).
    // Raised from 35_400 to 35_800 on purpose (2026-11-15): zetta:chats, the search of earlier chats, which every bot reads (~400).
    // Raised from 35_800 to 36_200 on purpose (2026-11-15): the new workflow steps (tool, approval, wait, for_each, retry) in the zetta:workflow line (~330).
    // Raised from 36_200 to 36_300 on purpose (2026-11-16): `role` on zetta:bot update (~30).
    // Raised from 36_300 to 36_800 on purpose (2026-11-18): the zetta:lessons line (~390) lets the Chief read and change what the bots learned.
    // Raised from 36_800 to 37_100 on purpose (2026-11-22): the zetta:mailbox line (~430) lets the Chief list, hand out, rename, connect (a form) and disconnect mailboxes.
    // Raised from 37_100 to 37_400 on purpose (2026-11-22): give_address and senders on the zetta:mailbox line (~190) let the Chief give a bot its own address.
    // Raised from 37_400 to 38_000 on purpose (2026-11-23): the zetta:phone line (~560) lets the Chief ask for, change and release a bot's phone number.
    // Raised from 38_000 to 38_200 on purpose (2026-11-23): attach and reassign on the zetta:phone line (~120) let an administrator give a bot a number the account owns.
    // Raised from 38_200 to 38_600 on purpose (2026-11-23): the zetta:setting line (~400) lets an administrator's Chief read and change server settings.
    // Raised from 38_600 to 39_300 on purpose (2026-12-04): the zetta:ask line (~600) lets every bot ask the user with a card.
    // Raised from 39_300 to 39_700 on purpose (2026-12-06): the zetta:limits line (~330) lets the Chief read what each bot's account may still use.
    // Raised from 39_700 to 40_100 on purpose (2026-12-07): the zetta:engine line (~320) lets root ask the Chief to install Claude Code, Codex or Pi.
    // Raised from 40_100 to 40_300 on purpose (2026-12-14): trigger_condition and `condition` on trigger_add in the zetta:routine line (~140).
    // Raised from 40_300 to 40_900 on purpose (2026-12-14): the look of an artifact and the slides rule in the zetta:artifact line (~560).
    // Raised from 40_900 to 41_000 on purpose (2026-12-14): "urgency" on a task for a person and the raising list (~120), read by every bot.
    // Raised from 41_000 to 41_900 on purpose (2026-12-14): the zetta:account_use and zetta:workspace_rule lines (~890) let the Chief read and
    // change whose account a shared bot uses and, for an administrator, the workspace rules.
    // Raised from 41_900 to 42_000 on purpose (2026-12-15): "agent" on zetta:create_bot and zetta:bot update (~160) lets the Chief put a
    // bot on one of the user's AG-UI agents, named by its name.
    // Raised from 42_000 to 42_500 on purpose (2026-12-16): the zetta:review block (~490) lets every bot read the notes of a review of its
    // video or picture and add the next version.
    // Raised from 42_500 to 42_700 on purpose (2026-12-16): the `budget` action of zetta:claude (~150) lets the Chief set a bot's monthly
    // budget in dollars.
    // Raised from 42_700 to 43_100 on purpose (2026-12-16): the zetta:drive block (~400) lets every bot list, read and write the
    // files of the workspace drive.
    expect(chief.length).toBeLessThan(43_100);
    expect(toolPreamble("off", false, false)).not.toContain("next_wave");
  });
  test("every bot is told that [suggest only] items change by suggestion and [read only] items not at all", () => {
    for (const preamble of [toolPreamble("off", false, false), toolPreamble("off", false, true)])
      for (const needed of ["[suggest only]", "[read only]", '"action":"suggest"'])
        expect(preamble).toContain(needed);
  });
  test("create_team defaults to no goal, no context and no members", () => {
    expect(parseTools('```zetta:create_team\n{"name":"Launch"}\n```').calls).toEqual([
      { kind: "create_team", args: { name: "Launch", goal: "", context: "", members: [] } },
    ]);
  });
});

describe("zetta:memory as the bots' database", () => {
  const fence = (body: string) => "```zetta:memory\n" + body + "\n```";
  const parse = (body: string) => parseTools(fence(body));

  test("every bot is told to keep lists and records in memory, with list and append", () => {
    const text = toolPreamble("off");
    expect(text).toContain("as your database");
    expect(text).toContain('{"action":"list","tags":["list"]}');
    expect(text).toContain('{"action":"append","slug","content"');
    expect(text).toContain("under 15000 characters");
  });

  test("list and append are valid calls; unknown fields and out-of-range values are not", () => {
    expect(
      parse('{"action":"list","tags":["list"],"tagMode":"all","type":"solo","days":7,"limit":10}')
        .calls,
    ).toHaveLength(1);
    expect(parse('{"action":"list"}').calls).toHaveLength(1);
    expect(
      parse('{"action":"append","slug":"choquei-sources","content":"https://example.invalid/feed"}')
        .calls,
    ).toHaveLength(1);
    for (const bad of [
      '{"action":"list","type":"all"}',
      '{"action":"list","limit":51}',
      '{"action":"list","days":0}',
      '{"action":"list","query":"words"}',
      '{"action":"append","slug":"x"}',
      '{"action":"append","slug":"x","content":""}',
      `{"action":"append","slug":"x","content":"${"y".repeat(8001)}"}`,
    ])
      expect(parse(bad).calls).toEqual([]);
  });
});

describe("app link block", () => {
  test("it is built as one fenced JSON block and is not a tool call", () => {
    const block = appLinkBlock({ app: "lista", name: "To `do`" });
    expect(block).toBe('```zetta:app.linkto\n{"app":"lista","name":"To \'do\'"}\n```');
    const r = parseTools(`Here it is.\n\n${block}`);
    expect(r.calls).toEqual([]);
    expect(r.rejected).toEqual([]);
    expect(r.text).toContain("```zetta:app.linkto");
  });
  test("the app tool still parses next to a link block", () => {
    const r = parseTools(
      `${appLinkBlock({ app: "x" })}\n\n\`\`\`zetta:app\n{"action":"guide"}\n\`\`\``,
    );
    expect(r.calls.map((c) => c.kind)).toEqual(["app"]);
    expect(r.text).toContain("zetta:app.linkto");
  });
});

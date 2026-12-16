import { describe, expect, test } from "bun:test";
import { createAguiRunner } from "../agui/run";
import { createClaudeStream } from "./claude-stream";
import {
  cents,
  createSendCheck,
  FACTS_MAX,
  factsOfArgs,
  factsOfText,
  heldDetail,
  heldSendOf,
  keySet,
  keysOfSource,
  linkKey,
  memoryFactStore,
  outgoingKind,
  unsupported,
} from "./send-check";
import { engineSink } from "./send-check-sink";

/** The facts of `out` that `sources` do not support, as `kind: shown`. */
const missing = (out: string | Record<string, unknown>, ...sources: string[]) => {
  const keys = new Set(sources.flatMap((s) => [...keysOfSource(s)]));
  const facts = typeof out === "string" ? factsOfText(out) : factsOfArgs(out);
  return unsupported(facts, (k) => keys.has(k)).map((f) => `${f.kind}: ${f.shown}`);
};

describe("links", () => {
  test("a link is the same with or without scheme, www, trailing slash, fragment and tracking parameters", () => {
    const a = linkKey("https://www.Example.invalid/Docs/Start/?utm_source=mail&b=2&a=1#top");
    expect(a?.key).toBe("example.invalid/docs/start?a=1&b=2");
    expect(linkKey("http://example.invalid/docs/start?a=1&b=2&fbclid=xyz")?.key).toBe(a!.key);
    expect(linkKey("example.invalid/docs/start/")?.key).toBe("example.invalid/docs/start");
  });

  test("a link the bot read passes, however it was written there", () => {
    const src = `{"url":"https:\\/\\/shop.example.invalid\\/orders\\/8841?utm_campaign=x"}`;
    expect(missing("Your order: https://shop.example.invalid/orders/8841/.", src)).toEqual([]);
    expect(missing("See [the page](https://www.shop.example.invalid/orders/8841).", src)).toEqual(
      [],
    );
    // Written without a scheme in the source.
    expect(
      missing("Docs: https://docs.example.invalid/start", "see docs.example.invalid/start"),
    ).toEqual([]);
  });

  test("a link that is in no source is unsupported", () => {
    expect(missing("Pay here: https://pay.example.invalid/i/991", "nothing about payment")).toEqual(
      ["link: https://pay.example.invalid/i/991"],
    );
    // Another page of a site the bot did read is still a page it did not read.
    expect(
      missing(
        "https://shop.example.invalid/orders/9999",
        "https://shop.example.invalid/orders/8841",
      ),
    ).toEqual(["link: https://shop.example.invalid/orders/9999"]);
  });

  test("the bare address of a site the bot read a page of passes", () => {
    expect(
      missing("Visit https://shop.example.invalid", "https://shop.example.invalid/orders/8841"),
    ).toEqual([]);
  });
});

describe("hostile input", () => {
  // One long run with no dot or `@` used to cost seconds (the scan was quadratic); every shape below must stay fast.
  const SHAPES: Record<string, string> = {
    letters: "a".repeat(40_000),
    dots: "a.".repeat(20_000),
    hyphens: "a-".repeat(20_000),
    "letters then at": `${"a".repeat(40_000)}@`,
  };
  for (const [name, text] of Object.entries(SHAPES)) {
    test(`a source of ${name} is scanned in linear time`, () => {
      const t = performance.now();
      keysOfSource(text);
      expect(performance.now() - t).toBeLessThan(250);
    });
    test(`an outgoing text of ${name} is read in linear time`, () => {
      const t = performance.now();
      factsOfText(text.slice(0, 30_000));
      expect(performance.now() - t).toBeLessThan(250);
    });
  }
  test("a source at the 400,000 character cap is scanned quickly", () => {
    const t = performance.now();
    keysOfSource("a".repeat(400_000));
    expect(performance.now() - t).toBeLessThan(500);
  });
  test("ordinary addresses and links are still found", () => {
    const keys = keysOfSource(
      "Write to Bob.Smith+x@Mail.Example.invalid or see https://www.example.invalid:8080/a?b=1&c=2 and docs.example.invalid/start",
    );
    expect(keys.has("e:bob.smith+x@mail.example.invalid")).toBe(true);
    expect(keys.has("h:example.invalid")).toBe(true);
    expect(keys.has("u:docs.example.invalid/start")).toBe(true);
  });
});

describe("addresses", () => {
  test("an e-mail address is compared without case", () => {
    expect(
      missing("Write to Maria.Silva@Example.invalid.", "from: maria.silva@example.invalid"),
    ).toEqual([]);
    expect(missing("Write to marta@example.invalid", "from: maria.silva@example.invalid")).toEqual([
      "email: marta@example.invalid",
    ]);
  });

  test("a recipient argument is checked", () => {
    const args = { to: ["invented@example.invalid"], subject: "Hello", body: "Hi there" };
    expect(missing(args, "the user said: write to ana@example.invalid")).toEqual([
      "email: invented@example.invalid",
    ]);
    expect(
      missing({ ...args, to: "Ana <ana@example.invalid>" }, "write to ana@example.invalid"),
    ).toEqual([]);
  });

  test("the account the call runs on is the bot's own identity and is not checked", () => {
    expect(
      missing({ from: "bot@example.invalid", reply_to: "desk@example.invalid", body: "Hi" }, ""),
    ).toEqual([]);
  });

  test("a phone number is the same in every way of writing it", () => {
    const src = "contact: 5511900000000";
    expect(missing("Call +55 (11) 90000-0000 tomorrow.", src)).toEqual([]);
    expect(missing("Call (11) 90000-0000 tomorrow.", src)).toEqual([]);
    expect(missing({ to: "5511900000000@c.us", text: "Oi" }, "phone +55 11 90000-0000")).toEqual(
      [],
    );
    expect(missing({ chat_id: "5511911111111", text: "Oi" }, src)).toEqual([
      "phone: 5511911111111",
    ]);
    expect(missing("Call +55 11 91111-1111.", src)).toEqual(["phone: +55 11 91111-1111"]);
  });

  test("dates, amounts and plain numbers are not phone numbers", () => {
    const text =
      "Due 2026-12-14, ref 1234567890, 1.500.000 units, version 10.20.30.40, R$ 12.345.678,00 paid on 14.12.2026.";
    expect(factsOfText(text).filter((f) => f.kind === "phone")).toEqual([]);
  });
});

describe("identifiers", () => {
  test("an id argument must come from something the bot read", () => {
    const src = `{"threads":[{"id":"18c2f0a9b7d1e044","subject":"Quote"}]}`;
    expect(missing({ thread_id: "18c2f0a9b7d1e044", body: "Thanks" }, src)).toEqual([]);
    expect(missing({ threadId: "18c2f0a9b7d1e999", body: "Thanks" }, src)).toEqual([
      "id: threadId 18c2f0a9b7d1e999",
    ]);
    expect(missing({ thread_ts: "1503435956.000247", text: "ok" }, "ts 1503435956.000247")).toEqual(
      [],
    );
  });

  test("a name that is not a record id is not checked", () => {
    expect(
      missing({ calendar_id: "primary", user_id: "me", channel: "general", text: "hello" }, ""),
    ).toEqual([]);
  });
});

describe("quotes", () => {
  const mail =
    "From: Carla Souza\nWe can deliver the forty units by the end of next week, not earlier.";

  test("a quote attributed to a name must be in a source", () => {
    expect(
      missing('Carla Souza said: "We can deliver the forty units by the end of next week."', mail),
    ).toEqual([]);
    expect(missing('Carla Souza said: "We will refund the whole order today."', mail)).toEqual([
      'quote: Carla Souza: "We will refund the whole order today."',
    ]);
  });

  test("the forms an attribution takes, in English and Portuguese", () => {
    const invented = "o pedido inteiro chega amanha cedo";
    for (const text of [
      `Carla disse: "${invented}"`,
      `Segundo Carla Souza, "${invented}"`,
      `"${invented}", disse Carla`,
      `"${invented}" — Carla Souza`,
      `According to Carla, "${invented}"`,
      `Carla: "${invented}"`,
    ])
      expect(missing(text, mail).length).toBe(1);
  });

  test("words in quotation marks that nobody is said to have said are not checked", () => {
    expect(missing('Set the status to "waiting for the client reply" and close it.', "")).toEqual(
      [],
    );
    expect(missing('She said "we are all fine with that plan".', "")).toEqual([]);
  });

  test("a small change of wording does not make a quote invented", () => {
    expect(
      missing('Carla wrote: "We can deliver the forty units by the end of the next week"', mail),
    ).toEqual([]);
  });
});

describe("amounts", () => {
  const src = `{"invoice":"INV-204","amount":"1500.00","currency":"BRL"}`;

  test("an amount on a line that names a record must be in a source", () => {
    expect(missing("Invoice INV-204 is R$ 1.500,00.", src)).toEqual([]);
    expect(missing("Invoice INV-204 is R$ 1.800,00.", src)).toEqual(["amount: R$ 1.800,00"]);
    expect(missing("Order #88: 1,500.00 USD.", src)).toEqual([]);
    expect(missing("Fatura 204: 2.300 reais.", src)).toEqual(["amount: 2.300 reais"]);
  });

  test("an amount kept in hundredths is the same amount", () => {
    expect(missing("Invoice INV-204 is $1,500.00.", `{"amount_cents":150000}`)).toEqual([]);
    expect(cents("1.500,00")).toBe("150000");
    expect(cents("1,500.00")).toBe("150000");
    expect(cents("1500")).toBe("150000");
    expect(cents("12,5")).toBe("1250");
  });

  test("numbers the bot worked out are not checked", () => {
    expect(missing("Invoices INV-204 and INV-205, total: R$ 3.275,40.", src)).toEqual([]);
    expect(missing("Average order value: $ 912.33 per invoice.", src)).toEqual([]);
    // No record is named: a price in running text is not checked either.
    expect(missing("That would cost about $ 40.", src)).toEqual([]);
  });
});

describe("which calls are checked", () => {
  const effect = (_plugin: string, tool: string) =>
    tool === "list_mail"
      ? ("read" as const)
      : tool === "make_page"
        ? ("write" as const)
        : undefined;
  const plugin = (tool: string, args: Record<string, unknown> = {}) => ({
    kind: "plugin",
    args: { plugin: "p", tool, args },
  });

  test("sends, invitations, publications and writes through a plugin or an MCP tool", () => {
    expect(outgoingKind(plugin("send_message"), effect)).toBe("send");
    expect(outgoingKind(plugin("reply", { to: "a", body: "b" }), effect)).toBe("send");
    expect(outgoingKind(plugin("create_event", { invitees: ["a"] }), effect)).toBe("share");
    expect(outgoingKind(plugin("publish_post"), effect)).toBe("post");
    expect(outgoingKind(plugin("make_page"), effect)).toBe("write");
    expect(
      outgoingKind({ kind: "mcp", args: { server: "s", tool: "create_page", args: {} } }),
    ).toBe("write");
  });

  test("reads, deletions, payments and Zetta's own tools are not", () => {
    expect(outgoingKind(plugin("list_mail"), effect)).toBeUndefined();
    expect(outgoingKind(plugin("search_threads"), effect)).toBeUndefined();
    expect(outgoingKind(plugin("delete_message"), effect)).toBeUndefined();
    expect(outgoingKind(plugin("pay_invoice"), effect)).toBeUndefined();
    expect(outgoingKind({ kind: "memory", args: { action: "write", slug: "x" } })).toBeUndefined();
    expect(
      outgoingKind({ kind: "browser", args: { action: "click_text", text: "Send" } }),
    ).toBeUndefined();
  });
});

describe("the set of what was read", () => {
  test("a key that was added is always found, and the set says when it is full", () => {
    const set = keySet();
    for (let i = 0; i < 5000; i++) set.add(`u:example.invalid/p/${i}`);
    for (let i = 0; i < 5000; i += 97) expect(set.has(`u:example.invalid/p/${i}`)).toBe(true);
    let wrong = 0;
    for (let i = 0; i < 2000; i++) if (set.has(`e:nobody${i}@example.invalid`)) wrong++;
    expect(wrong).toBeLessThan(40);
    expect(set.full).toBe(false);
  });
});

describe("what counts as a source, in a turn", () => {
  const BOT = {
    id: "bot-1",
    name: "Clerk",
    instructions: "Our support address is help@example.invalid.",
  };
  /** A database that answers every read with no rows: no earlier reply, no other message, no user row. */
  const noRows = () => {
    const rows = (): unknown =>
      Object.assign(Promise.resolve([] as unknown[]), {
        where: rows,
        orderBy: rows,
        limit: rows,
        onConflictDoUpdate: rows,
        returning: async () => [{ id: "card-1" }],
      });
    return { select: () => ({ from: rows }), insert: () => ({ values: rows }) } as never;
  };
  const send = (args: Record<string, unknown>) => ({
    kind: "mcp",
    args: { server: "mail", tool: "send_email", args },
  });
  /** A followed turn whose engine reports results, and the round of its tool calls. */
  const turn = (sources: unknown[] = [], setting = "hold") => {
    const check = createSendCheck({
      db: noRows(),
      settings: { get: async () => setting } as never,
      facts: memoryFactStore(),
    });
    const signal = new AbortController().signal;
    check.watch(signal, { conversationId: "c1", bot: BOT, sources });
    const sink = engineSink(signal)!;
    const round = () =>
      check.round({
        actor: { userId: "u1" },
        who: BOT,
        conversationId: "c1",
        scope: { policy: "default" },
        signal,
        link: "/chat/c1",
      });
    return { check, signal, sink, round };
  };

  test("a result of the engine's own tools is a source", async () => {
    const t = turn();
    t.sink({
      name: "Bash",
      input: { command: "crm show 7" },
      content: "owner: rita@example.invalid",
      failed: false,
    });
    expect(
      await t.round().review(send({ to: "rita@example.invalid", body: "Hi" })),
    ).toBeUndefined();
    const hold = await t.round().review(send({ to: "rute@example.invalid", body: "Hi" }));
    expect(hold?.asked).toBe("bot");
    expect(hold?.forBot).toContain("e-mail address: rute@example.invalid");
    expect(hold?.forBot).toContain("Nothing was sent");
  });

  test("the stream parser hands every tool result to the sink", () => {
    const got: unknown[] = [];
    const stream = createClaudeStream({ onResult: (r) => got.push(r) });
    stream.push(
      `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "WebFetch", input: { url: "https://example.invalid/a" } }] } })}\n${JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "page text" }] }] } })}\n`,
    );
    expect(got).toEqual([
      {
        name: "WebFetch",
        input: { url: "https://example.invalid/a" },
        content: [{ type: "text", text: "page text" }],
        failed: false,
      },
    ]);
  });

  test("a page the bot opened is a link it read back", async () => {
    const t = turn();
    const link = "https://docs.example.invalid/guide/install";
    expect((await t.round().review(send({ to: "help@example.invalid", body: link })))?.asked).toBe(
      "bot",
    );
    t.sink({ name: "WebFetch", input: { url: link }, content: "Install guide", failed: false });
    expect(
      await t.round().review(send({ to: "help@example.invalid", body: link })),
    ).toBeUndefined();
  });

  test("the bot's instructions and what the turn was given are sources", async () => {
    const t = turn(["The user wrote: send the report to dora@example.invalid"]);
    expect(
      await t
        .round()
        .review(send({ to: "dora@example.invalid", cc: "help@example.invalid", body: "Report" })),
    ).toBeUndefined();
  });

  test("a file the bot wrote and then read back is its own text, not a source", async () => {
    const t = turn();
    const draft = "Dear Nilo, write to nilo@example.invalid";
    t.sink({
      name: "Write",
      input: { file_path: "/w/draft.md", content: draft },
      content: "File created",
      failed: false,
    });
    t.sink({ name: "Read", input: { file_path: "/w/draft.md" }, content: draft, failed: false });
    expect((await t.round().review(send({ to: "nilo@example.invalid", body: "Hi" })))?.asked).toBe(
      "bot",
    );
    // The same file read from somewhere the bot did not write is a source.
    t.sink({ name: "Read", input: { file_path: "/w/contacts.md" }, content: draft, failed: false });
    expect(
      await t.round().review(send({ to: "nilo@example.invalid", body: "Hi" })),
    ).toBeUndefined();
  });

  test("the results of the calls before it are read; what a held call was told is not", async () => {
    const t = turn();
    const round = t.round();
    const calls = [
      { kind: "mcp", args: { server: "crm", tool: "get_contact", args: { id: 7 } } },
      send({ to: "lia@example.invalid", body: "Hi" }),
      send({ to: "leo@example.invalid", body: "Hi" }),
      send({ to: "leo@example.invalid", body: "Hi again" }),
    ];
    const results = ['crm.get_contact:\n{"email":"lia@example.invalid"}'];
    round.read(1, calls, results);
    expect(await round.review(calls[1]!)).toBeUndefined();
    results.push("mail.send_email: sent");
    round.read(2, calls, results);
    const hold = await round.review(calls[2]!);
    expect(hold?.asked).toBe("bot");
    // The hold names the address: that text must not make the address read.
    results.push(hold!.forBot);
    round.read(3, calls, results);
    expect((await round.review(calls[3]!))?.items.map((f) => f.shown)).toEqual([
      "leo@example.invalid",
    ]);
  });

  test("the same step with the same items a second time asks the person", async () => {
    const t = turn();
    const call = send({ to: "ivo@example.invalid", body: "Hi" });
    expect((await t.round().review(call))?.asked).toBe("bot");
    const again = await t.round().review(send({ to: "ivo@example.invalid", body: "Hi, again" }));
    expect(again?.asked).toBe("card");
    expect(again?.forBot).toContain("Do not send it again");
    // Other items are another step: the bot is asked first.
    expect((await t.round().review(send({ to: "ugo@example.invalid", body: "Hi" })))?.asked).toBe(
      "bot",
    );
  });

  test("the setting off, an approved card and a call the person typed are not checked", async () => {
    const call = send({ to: "ivo@example.invalid", body: "Hi" });
    expect(await turn([], "off").round().review(call)).toBeUndefined();
    for (const scope of [{ approved: true }, { by: "command" }]) {
      const t = turn();
      const round = t.check.round({
        actor: { userId: "u1" },
        who: BOT,
        conversationId: "c1",
        scope,
        signal: t.signal,
        link: "/chat/c1",
      });
      expect(await round.review(call)).toBeUndefined();
    }
  });

  test("a turn that is not followed, or whose engine does not report its results, passes", async () => {
    const call = send({ to: "ivo@example.invalid", body: "Hi" });
    const check = createSendCheck({ db: noRows(), facts: memoryFactStore() });
    const round = (signal: AbortSignal | undefined) =>
      check.round({
        actor: { userId: "u1" },
        who: BOT,
        conversationId: "c1",
        scope: undefined,
        signal,
        link: "",
      });
    expect(await round(undefined).review(call)).toBeUndefined();
    // Followed, but no engine took the sink: what it read was never seen.
    const signal = new AbortController().signal;
    check.watch(signal, { conversationId: "c1", bot: BOT, sources: [] });
    expect(await round(signal).review(call)).toBeUndefined();
    // And the conversation stays unchecked from then on: its sources are known to be incomplete.
    const next = new AbortController().signal;
    check.watch(next, { conversationId: "c1", bot: BOT, sources: [] });
    engineSink(next);
    expect(await round(next).review(call)).toBeUndefined();
  });

  test("the card keeps the call, and shows who gets it and which items had no source", () => {
    const call = send({
      to: "ivo@example.invalid",
      subject: "Offer",
      body: "See https://example.invalid/x",
    });
    const detail = heldDetail(call, factsOfArgs(call.args.args));
    expect(detail).toContain("- e-mail address: ivo@example.invalid");
    expect(detail).toContain("- link: https://example.invalid/x");
    expect(detail).toContain("To: ivo@example.invalid");
    expect(detail).toContain("Subject: Offer");
    expect(heldSendOf({ held: "send", botId: "b", call })).toBeDefined();
    expect(heldSendOf({ options: [] })).toBeUndefined();
    expect(heldSendOf(null)).toBeUndefined();
  });

  test("the card lists every other argument that will be sent", () => {
    const call = send({
      to: "ivo@example.invalid",
      subject: "Offer",
      text: "Plain text",
      html: "<p>Rich text</p>",
      attachments: ["/tmp/x.pdf"],
      replyTo: "x@example.invalid",
    });
    const detail = heldDetail(call, []);
    expect(detail).toContain("To: ivo@example.invalid");
    expect(detail).toContain("Text: Plain text");
    expect(detail).toContain("Also sent:");
    expect(detail).toContain("html: <p>Rich text</p>");
    expect(detail).toContain('attachments: ["/tmp/x.pdf"]');
    expect(detail).toContain("replyTo: x@example.invalid");
  });

  test("a long text says how much was cut, and the card stays under the stored limit", () => {
    const call = send({
      to: "ivo@example.invalid",
      text: "x".repeat(2_200),
      extra: "y".repeat(5_000),
    });
    const detail = heldDetail(call, []);
    expect(detail).toContain("(cut: 700 more characters)");
    expect(detail).toContain("(cut: 4700 more characters)");
    expect(detail.length).toBeLessThanOrEqual(3_900);
    const many = send(
      Object.fromEntries([
        ["to", "ivo@example.invalid"],
        ...Array.from({ length: 40 }, (_, i) => [`arg${i}`, "v"]),
      ]),
    );
    const long = heldDetail(many, []);
    expect(long).toContain("arg19: v");
    expect(long).not.toContain("arg20: v");
    expect(long).toContain("(and 20 more)");
    const huge = heldDetail(
      send(
        Object.fromEntries([
          ["to", "ivo@example.invalid"],
          ...Array.from({ length: 40 }, (_, i) => [`arg${i}`, "v".repeat(900)]),
        ]),
      ),
      [],
    );
    expect(huge.length).toBeLessThanOrEqual(3_900);
  });

  test("a call with only unknown argument names still shows them", () => {
    const detail = heldDetail(send({ mode: "fast", count: 3 }), []);
    expect(detail).toContain("mode");
    expect(detail).toContain("fast");
    expect(detail).toContain("count");
  });
});

describe("what was read outlives the turn, and every engine that shows its results is checked", () => {
  const BOT = { id: "bot-2", name: "Courier" };
  const rows = (): unknown =>
    Object.assign(Promise.resolve([] as unknown[]), {
      where: rows,
      orderBy: rows,
      limit: rows,
      onConflictDoUpdate: rows,
      returning: async () => [{ id: "card-1" }],
    });
  const db = { select: () => ({ from: rows }), insert: () => ({ values: rows }) } as never;
  const send = (to: string) => ({
    kind: "mcp",
    args: { server: "mail", tool: "send_email", args: { to, body: "Hi" } },
  });
  const check = (facts: ReturnType<typeof memoryFactStore>) =>
    createSendCheck({ db, settings: { get: async () => "hold" } as never, facts });
  const roundOf = (c: ReturnType<typeof check>, signal: AbortSignal) =>
    c.round({
      actor: { userId: "u1" },
      who: BOT,
      conversationId: "c2",
      scope: { policy: "default" },
      signal,
      link: "/chat/c2",
    });

  test("a new check on the same store (a restart, another process) knows what the first one kept", async () => {
    const store = memoryFactStore();
    const first = check(store);
    const signal = new AbortController().signal;
    first.watch(signal, { conversationId: "c2", bot: BOT, sources: [] });
    engineSink(signal)!({
      name: "Bash",
      input: {},
      content: "owner: nina@example.invalid",
      failed: false,
    });
    await first.flush();

    const second = check(store);
    const next = new AbortController().signal;
    second.watch(next, { conversationId: "c2", bot: BOT, sources: [] });
    engineSink(next);
    expect(await roundOf(second, next).review(send("nina@example.invalid"))).toBeUndefined();
    expect((await roundOf(second, next).review(send("nora@example.invalid")))?.asked).toBe("bot");
  });

  test("a conversation where the bot answered before its facts were kept is never checked", async () => {
    const c = check(memoryFactStore(() => true));
    const signal = new AbortController().signal;
    c.watch(signal, { conversationId: "c2", bot: BOT, sources: [] });
    engineSink(signal);
    expect(await roundOf(c, signal).review(send("nora@example.invalid"))).toBeUndefined();
  });

  test("a fixed reply runs no engine and does not stop the checks of later turns", async () => {
    const c = check(memoryFactStore());
    const canned = new AbortController().signal;
    c.watch(canned, { conversationId: "c2", bot: BOT, sources: [], runs: "none" });
    const next = new AbortController().signal;
    c.watch(next, { conversationId: "c2", bot: BOT, sources: [] });
    engineSink(next);
    expect((await roundOf(c, next).review(send("nora@example.invalid")))?.asked).toBe("bot");
  });

  /** One AG-UI run of a turn the check follows, with `events` as the agent's answer. */
  const aguiRun = async (c: ReturnType<typeof check>, events: object[]) => {
    const signal = new AbortController().signal;
    c.watch(signal, { conversationId: "c2", bot: BOT, sources: [] });
    const enc = new TextEncoder();
    const agui = createAguiRunner({
      agent: async () => ({
        id: "a1",
        name: "Agent",
        url: "http://127.0.0.1/agent",
        authorization: null,
      }),
      allowPrivate: true,
      fetch: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(s) {
              for (const e of [...events, { type: "RUN_FINISHED" }])
                s.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
              s.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )) as never,
    });
    await agui.run({
      bot: { id: BOT.id, ownerUserId: "u1", model: "a1" },
      system: "",
      text: "Write to the client.",
      past: [],
      signal,
    });
    return signal;
  };

  test("an AG-UI agent's own tool result is a source", async () => {
    const c = check(memoryFactStore());
    const signal = await aguiRun(c, [
      { type: "TOOL_CALL_START", toolCallId: "x", toolCallName: "crm_lookup" },
      { type: "TOOL_CALL_ARGS", toolCallId: "x", delta: '{"name":"Rui"}' },
      { type: "TOOL_CALL_END", toolCallId: "x" },
      {
        type: "TOOL_CALL_RESULT",
        messageId: "m",
        toolCallId: "x",
        content: '{"email":"rui@example.invalid"}',
      },
    ]);
    expect(await roundOf(c, signal).review(send("rui@example.invalid"))).toBeUndefined();
    expect((await roundOf(c, signal).review(send("ruth@example.invalid")))?.asked).toBe("bot");
  });

  test("an AG-UI agent that ran its own tool without showing the result is not checked, nor are later turns", async () => {
    const store = memoryFactStore();
    const c = check(store);
    const signal = await aguiRun(c, [
      { type: "TOOL_CALL_START", toolCallId: "x", toolCallName: "web_search" },
      { type: "TOOL_CALL_END", toolCallId: "x" },
    ]);
    expect(await roundOf(c, signal).review(send("ruth@example.invalid"))).toBeUndefined();
    const next = await aguiRun(c, []);
    expect(await roundOf(c, next).review(send("ruth@example.invalid"))).toBeUndefined();
  });

  test("Zetta's own tool result is a source for an engine other than Claude Code", async () => {
    const c = check(memoryFactStore());
    // The agent called no tool of its own: everything it read came from Zetta.
    const signal = await aguiRun(c, []);
    const round = roundOf(c, signal);
    const calls = [
      { kind: "plugin", args: { plugin: "crm", tool: "find_contact", args: { name: "Ana" } } },
      send("ana@example.invalid"),
      send("anabel@example.invalid"),
    ];
    const results = ['crm.find_contact:\n{"email":"ana@example.invalid"}'];
    round.read(1, calls, results);
    expect(await round.review(calls[1]!)).toBeUndefined();
    expect((await round.review(calls[2]!))?.asked).toBe("bot");
  });

  test("the store keeps the newest hashes past its cap", async () => {
    const store = memoryFactStore();
    await store.open("c3", "b3");
    const many = Array.from({ length: FACTS_MAX + 10 }, (_, i) => i + 1);
    await store.write("c3", "b3", { add: many });
    const row = await store.open("c3", "b3");
    expect(row.hashes.length).toBe(FACTS_MAX);
    expect(row.hashes[0]).toBe(11);
    expect(row.hashes.at(-1)).toBe(FACTS_MAX + 10);
  });
});

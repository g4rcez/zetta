import { describe, expect, test } from "bun:test";
import {
  APP_FILES_REVIEW_MAX,
  cutText,
  describeAppCode,
  describeArgs,
  describeSend,
  describeFileList,
  describeGraph,
  describeMemoryAction,
  GRAPH_REVIEW_MAX_NODES,
  GRAPH_SHOWN,
  LONG_TEXT_SHOWN,
  TOTAL_LIMIT,
  VALUE_LIMIT,
} from "./describe-args";

describe("describeArgs", () => {
  test("shows one key: value line per argument", () => {
    expect(describeArgs({ chat: "5511900000000", text: "hello", n: 3, ok: true })).toBe(
      "chat: 5511900000000\ntext: hello\nn: 3\nok: true",
    );
  });

  test("shows nothing for no arguments", () => {
    expect(describeArgs({})).toBe("");
    expect(describeArgs(undefined)).toBe("");
    expect(describeArgs(null)).toBe("");
    expect(describeArgs("text")).toBe("");
    expect(describeArgs(["a"])).toBe("");
  });

  test("skips undefined values and keeps null", () => {
    expect(describeArgs({ a: undefined, b: null })).toBe("b: null");
  });

  test("cuts a long value with a visible count of what is left out", () => {
    const shown = describeArgs({ text: "x".repeat(VALUE_LIMIT + 25) });
    expect(shown).toBe(`text: ${"x".repeat(VALUE_LIMIT)}… 25 more characters`);
  });

  test("keeps a value at the limit whole", () => {
    expect(describeArgs({ text: "y".repeat(VALUE_LIMIT) })).toBe(
      `text: ${"y".repeat(VALUE_LIMIT)}`,
    );
  });

  test("cuts the whole text with a visible count", () => {
    const args = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`k${i}`, "z".repeat(200)]),
    );
    const shown = describeArgs(args);
    const full = Object.entries(args)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n");
    expect(shown.startsWith(full.slice(0, TOTAL_LIMIT))).toBe(true);
    expect(shown.endsWith(`… ${full.length - TOTAL_LIMIT} more characters`)).toBe(true);
    expect(shown.length).toBeLessThan(TOTAL_LIMIT + 60);
  });

  test("renders nested values as compact JSON under the same cut", () => {
    expect(describeArgs({ to: { name: "Ana", tags: ["a", "b"] } })).toBe(
      'to: {"name":"Ana","tags":["a","b"]}',
    );
    const long = describeArgs({ rows: Array.from({ length: 200 }, (_, i) => i) });
    expect(long).toContain("more characters");
    expect(long.length).toBeLessThan(VALUE_LIMIT + 60);
  });

  test("hides the value of a credential key, at any depth", () => {
    const shown = describeArgs({
      apiKey: "sk-test-123",
      api_key: "sk-test-456",
      Authorization: "Bearer sk-test-789",
      accessToken: "sk-test-abc",
      client_secret: "sk-test-def",
      password: "hunter2",
      passphrase: "correct horse",
      cookie: "sid=1",
      headers: { authorization: "Bearer sk-test-ghi", accept: "text/plain" },
      text: "hello",
    });
    expect(shown).not.toContain("sk-test");
    expect(shown).not.toContain("hunter2");
    expect(shown).not.toContain("correct horse");
    expect(shown).not.toContain("sid=1");
    expect(shown).toContain("apiKey: [hidden]");
    expect(shown).toContain("cookie: [hidden]");
    expect(shown).toContain('headers: {"authorization":"[hidden]","accept":"text/plain"}');
    expect(shown).toContain("text: hello");
  });

  test("keeps the lines of a multi-line value under its key", () => {
    expect(describeArgs({ text: "one\ntwo", next: "x" })).toBe("text: one\n  two\nnext: x");
  });
});

describe("cutText", () => {
  test("leaves a short text and cuts a long one with a count", () => {
    expect(cutText("abc", 3)).toBe("abc");
    expect(cutText("abcd", 3)).toBe("abc… 1 more characters");
  });
});

describe("describeMemoryAction", () => {
  test("a write has a row for every field it writes", () => {
    const rows = describeMemoryAction({
      action: "write",
      slug: "acme",
      title: "Acme",
      type: "solo",
      tags: ["a", "b"],
      howto: "when asked",
      content: "body",
      score: 50,
      sources: ["task:1", "url:https://example.invalid"],
    });
    expect(Object.fromEntries(rows.map((r) => [r.field, r.to]))).toEqual({
      memory: "acme",
      action: "write",
      title: "Acme",
      type: "solo",
      tags: "a, b",
      howto: "when asked",
      content: "body",
      score: "50",
      sources: "task:1, url:https://example.invalid",
    });
  });

  test("other actions show the action and each argument", () => {
    expect(describeMemoryAction({ action: "archive", slug: "old" })).toEqual([
      { field: "memory", to: "old" },
      { field: "action", to: "archive" },
    ]);
    const link = describeMemoryAction({ action: "link", slug: "a", to: "b", relation: "part-of" });
    expect(link.map((r) => `${r.field}=${r.to}`)).toEqual([
      "memory=a",
      "action=link",
      "to=b",
      "relation=part-of",
    ]);
  });

  test("long text is cut at its limit with a count, short fields at theirs", () => {
    const rows = describeMemoryAction({
      action: "write",
      slug: "s",
      title: "t".repeat(VALUE_LIMIT + 5),
      content: "c".repeat(LONG_TEXT_SHOWN + 7),
    });
    expect(rows.find((r) => r.field === "content")!.to).toEndWith("… 7 more characters");
    expect(rows.find((r) => r.field === "title")!.to).toEndWith("… 5 more characters");
  });
});

describe("describeGraph", () => {
  const prompt = (next: string, template = "do it") => ({
    type: "prompt",
    botId: "bot-1",
    template,
    next,
  });
  const chain = (n: number) =>
    Object.fromEntries([
      ...Array.from({ length: n }, (_, i) => [
        `p${i + 1}`,
        prompt(i + 1 === n ? "e" : `p${i + 2}`),
      ]),
      ["e", { type: "end" }],
    ]);

  test("shows all 25 steps and every connection, with a condition and a decision", () => {
    const nodes: Record<string, unknown> = chain(25);
    nodes.p24 = prompt("c");
    // oxlint-disable-next-line unicorn/no-thenable
    nodes.c = { type: "condition", contains: "NEEDLE", then: "p25", else: "d" };
    nodes.d = { type: "decision", question: "Which?", choices: { yes: "p25", no: "e" } };
    const out = describeGraph({ start: "p1", nodes });
    expect("text" in out).toBe(true);
    const text = "text" in out ? out.text : "";
    expect(text.startsWith("start: p1\n")).toBe(true);
    expect(text).toContain("p25: prompt");
    expect(text).toContain('c -> p25 (when it contains "NEEDLE")');
    expect(text).toContain("c -> d (otherwise)");
    expect(text).toContain('d -> p25 (when "yes")');
    expect(text).toContain("p3 -> p4");
    expect(text).not.toContain("more steps");
  });

  test("cuts a long template with a count and hides credential-named tool arguments", () => {
    const out = describeGraph({
      start: "a",
      nodes: {
        a: prompt("t", "x".repeat(VALUE_LIMIT + 9)),
        t: {
          type: "tool",
          botId: "b",
          kind: "plugin",
          target: "web",
          tool: "get",
          args: { apiKey: "sk-test-1", q: "hello" },
          next: "e",
        },
        e: { type: "end" },
      },
    });
    const text = "text" in out ? out.text : "";
    expect(text).toContain("… 9 more characters");
    expect(text).toContain('"apiKey":"[hidden]"');
    expect(text).not.toContain("sk-test-1");
  });

  test("the steps that do not fit end in a count; a graph above the limit is refused", () => {
    const nodes = Object.fromEntries(
      Array.from({ length: GRAPH_REVIEW_MAX_NODES }, (_, i) => [
        `n${i}`,
        prompt(`n${i + 1}`, "y".repeat(VALUE_LIMIT)),
      ]),
    );
    const out = describeGraph({ start: "n0", nodes });
    const text = "text" in out ? out.text : "";
    expect(text).toMatch(/… \d+ more steps$/);
    expect(text.length).toBeLessThan(GRAPH_SHOWN + 100);
    const tooBig = describeGraph({ start: "n0", nodes: { ...nodes, extra: { type: "end" } } });
    expect(tooBig).toEqual({ tooLarge: GRAPH_REVIEW_MAX_NODES + 1 });
  });

  test("a graph with no steps shows only what it has", () => {
    expect(describeGraph(undefined)).toEqual({ text: "" });
    expect(describeGraph({ start: "a", nodes: {} })).toEqual({ text: "start: a" });
  });
});

describe("describeFileList and describeAppCode", () => {
  test("lists every name, one per line, and refuses past the limit", () => {
    const paths = Array.from({ length: APP_FILES_REVIEW_MAX }, (_, i) => `lib/file-name-${i}.ts`);
    const out = describeFileList(paths);
    expect("text" in out && out.text.split("\n")).toEqual(paths);
    expect(describeFileList([...paths, "one-more.ts"])).toEqual({
      tooMany: APP_FILES_REVIEW_MAX + 1,
    });
  });

  test("shows the code outside the page, cut with a count; the page is not code", () => {
    const shown = describeAppCode([
      { path: "index.ts", content: "a".repeat(LONG_TEXT_SHOWN + 3) },
      { path: "ui/index.html", content: "<p>page</p>" },
      { path: "lib/old.ts", content: undefined, removed: true },
      { path: "lib/kept.ts", content: undefined },
    ]);
    expect(shown).toContain("--- index.ts\n");
    expect(shown).toContain("… 3 more characters");
    expect(shown).not.toContain("page");
    expect(shown).toContain("--- lib/old.ts (removed)");
    expect(shown).toContain("--- lib/kept.ts (kept as stored");
  });
});

describe("describeSend", () => {
  test("a mail reads as who gets it, the subject and the text; the other arguments follow", () => {
    expect(
      describeSend({
        to: ["ana@example.invalid", { email: "rui@example.invalid", name: "Rui" }],
        cc: "team@example.invalid",
        subject: "Friday",
        body: "See you at ten.\nBring the report.",
        threadId: "t-1",
      }),
    ).toEqual([
      { field: "send_to", to: "ana@example.invalid, Rui <rui@example.invalid>" },
      { field: "send_cc", to: "team@example.invalid" },
      { field: "send_subject", to: "Friday" },
      { field: "send_text", to: "See you at ten.\nBring the report." },
      { field: "send_more", to: "threadId: t-1" },
    ]);
  });

  test("a chat message reads from the names a chat tool uses", () => {
    expect(describeSend({ chatId: "5511900000000", text: "On my way" })).toEqual([
      { field: "send_to", to: "5511900000000" },
      { field: "send_text", to: "On my way" },
    ]);
  });

  test("a long text is cut with a count, and a credential is never shown", () => {
    const rows = describeSend({
      to: "a@example.invalid",
      text: "x".repeat(4010),
      api_key: "sk-test-1",
    });
    expect(rows.find((r) => r.field === "send_text")?.to).toContain("… 10 more characters");
    expect(rows.find((r) => r.field === "send_more")?.to).toBe("api_key: [hidden]");
  });

  test("arguments that name no recipient and no text give nothing, so the caller shows them as before", () => {
    expect(describeSend({ id: "m-1" })).toEqual([]);
    expect(describeSend({ subject: "only" })).toEqual([]);
    expect(describeSend(undefined)).toEqual([]);
  });
});

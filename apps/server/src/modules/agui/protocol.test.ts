import { describe, expect, test } from "bun:test";
import { parseEvent, SseDecoder, SseOversizedError } from "./protocol";

const ok = (v: object) => {
  const p = parseEvent(JSON.stringify(v));
  if (!p.ok) throw new Error(`not parsed: ${p.reason}`);
  return p.event;
};

describe("AG-UI events", () => {
  test("every event type Zetta handles parses, and fields it does not read are stripped", () => {
    const cases: object[] = [
      { type: "RUN_STARTED", threadId: "t", runId: "r" },
      {
        type: "RUN_FINISHED",
        threadId: "t",
        runId: "r",
        outcome: { type: "success" },
        usage: [{ inputTokens: 10, outputTokens: 2, cachedInputTokens: 4 }],
      },
      { type: "RUN_ERROR", message: "boom", code: "E1" },
      { type: "TEXT_MESSAGE_START", messageId: "m", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "Hi" },
      { type: "TEXT_MESSAGE_END", messageId: "m" },
      { type: "TEXT_MESSAGE_CHUNK", messageId: "m", delta: "there" },
      { type: "TOOL_CALL_START", toolCallId: "c", toolCallName: "zetta_memory" },
      { type: "TOOL_CALL_ARGS", toolCallId: "c", delta: '{"a":' },
      { type: "TOOL_CALL_END", toolCallId: "c" },
      { type: "TOOL_CALL_CHUNK", toolCallId: "c", delta: "1}" },
      { type: "TOOL_CALL_RESULT", messageId: "m2", toolCallId: "c", content: "done" },
      { type: "STEP_STARTED", stepName: "search" },
      { type: "STEP_FINISHED", stepName: "search" },
      { type: "STATE_SNAPSHOT", snapshot: { a: 1 } },
      { type: "STATE_DELTA", delta: [{ op: "add", path: "/a", value: 1 }] },
      { type: "CUSTOM", name: "x", value: 1 },
      { type: "REASONING_START", messageId: "r1" },
    ];
    for (const c of cases)
      expect(String(ok({ ...c, rawEvent: { big: true }, timestamp: 1 }).type)).toBe(
        (c as { type: string }).type,
      );
    const text = ok({ type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "x", rawEvent: 1 });
    expect(text).toEqual({ type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "x" });
  });

  test("an unknown type is dropped, and a known type with a bad shape is refused", () => {
    expect(parseEvent(JSON.stringify({ type: "MESSAGES_SNAPSHOT", messages: [] }))).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(parseEvent(JSON.stringify({ type: "SOMETHING_NEW" }))).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(parseEvent(JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", delta: "x" }))).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(parseEvent("not json")).toEqual({ ok: false, reason: "not_json" });
    expect(parseEvent("[1]")).toEqual({ ok: false, reason: "unknown" });
  });

  test("an oversized event is refused before it is parsed", () => {
    const big = JSON.stringify({
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "m",
      delta: "x".repeat(200),
    });
    expect(parseEvent(big, 100)).toEqual({ ok: false, reason: "oversized" });
  });
});

describe("Server-Sent Events", () => {
  test("events split across chunks, CRLF, comments and multi-line data", () => {
    const d = new SseDecoder();
    expect(d.push(': keep-alive\r\n\r\ndata: {"a"')).toEqual([]);
    expect(d.push(":1}\r")).toEqual([]);
    expect(d.push("\n\r\n")).toEqual(['{"a":1}']);
    expect(d.push("event: x\nid: 3\ndata: line1\ndata: line2\n\n")).toEqual(["line1\nline2"]);
    expect(d.push("data:no-space\n")).toEqual([]);
    expect(d.end()).toEqual(["no-space"]);
  });

  test("bytes split inside a multi-byte character decode once", () => {
    const d = new SseDecoder();
    const bytes = new TextEncoder().encode('data: "olá"\n\n');
    expect(d.push(bytes.slice(0, 9))).toEqual([]);
    expect(d.push(bytes.slice(9))).toEqual(['"olá"']);
  });

  test("an event (or a line without its end) larger than the limit throws", () => {
    expect(() => new SseDecoder(50).push(`data: ${"x".repeat(60)}\n`)).toThrow(SseOversizedError);
    expect(() => new SseDecoder(50).push(`data: ${"x".repeat(60)}`)).toThrow(SseOversizedError);
    const d = new SseDecoder(50);
    d.push(`data: ${"x".repeat(30)}\n`);
    expect(() => d.push(`data: ${"x".repeat(30)}\n`)).toThrow(SseOversizedError);
  });
});

import { expect, test } from "bun:test";
import {
  ENGINE_LIMITS,
  noticeText,
  orderText,
  OWNER_LIMITS,
  parseNotice,
  parseOrder,
  type DeviceNotice,
  type DeviceOrder,
} from "./device-owner";

const ID = "0f3c1c9e-7a52-4b6c-9a0e-5d2f7f6a1b11";
const approval: DeviceNotice = {
  type: "approval",
  id: ID,
  method: "run",
  detail: "git status",
  bot: "Ops",
  expiresAt: 1_800_000_000_000,
};

test("every notice survives the trip", () => {
  for (const n of [
    approval,
    { type: "approval_closed", id: ID },
    { type: "capabilities", ownerAccess: true },
    { type: "capabilities", ownerAccess: false },
  ] as DeviceNotice[])
    expect(parseNotice(noticeText(n))).toEqual(n);
});

test("an order survives the trip, and only once or deny can be ordered", () => {
  for (const decision of ["once", "deny"] as const)
    expect(parseOrder(orderText({ type: "decide", id: ID, decision }))).toEqual({
      type: "decide",
      id: ID,
      decision,
    });
  // "Always" is the person's decision at the computer, never an order from outside.
  expect(parseOrder(JSON.stringify({ type: "decide", id: ID, decision: "always" }))).toBeNull();
  expect(parseOrder(JSON.stringify({ type: "decide", id: ID, decision: "yes" }))).toBeNull();
});

test("anything that is not exactly a notice is refused", () => {
  const bad: unknown[] = [
    null,
    undefined,
    42,
    "",
    "not json",
    "[]",
    "null",
    JSON.stringify({ type: "unknown" }),
    JSON.stringify({ type: "capabilities", ownerAccess: "yes" }),
    JSON.stringify({ type: "capabilities" }),
    JSON.stringify({ type: "approval_closed", id: "" }),
    JSON.stringify({ type: "approval_closed", id: "a".repeat(65) }),
    JSON.stringify({ type: "approval_closed", id: "has spaces and ! chars......" }),
    JSON.stringify({ ...approval, method: "delete" }),
    JSON.stringify({ ...approval, detail: "" }),
    JSON.stringify({ ...approval, bot: "" }),
    JSON.stringify({ ...approval, expiresAt: "soon" }),
    JSON.stringify({ ...approval, expiresAt: null }),
    JSON.stringify({ ...approval, id: undefined }),
  ];
  for (const raw of bad) expect(parseNotice(raw)).toBeNull();
});

test("a field over its limit makes the message invalid instead of being clipped", () => {
  expect(
    parseNotice(JSON.stringify({ ...approval, detail: "x".repeat(OWNER_LIMITS.detail) })),
  ).not.toBeNull();
  expect(
    parseNotice(JSON.stringify({ ...approval, detail: "x".repeat(OWNER_LIMITS.detail + 1) })),
  ).toBeNull();
  expect(
    parseNotice(JSON.stringify({ ...approval, bot: "b".repeat(OWNER_LIMITS.bot + 1) })),
  ).toBeNull();
  expect(parseNotice("x".repeat(9_000))).toBeNull();
});

test("extra fields are ignored, never carried along", () => {
  const parsed = parseNotice(JSON.stringify({ ...approval, token: "secret", admin: true }));
  expect(parsed).toEqual(approval);
  expect(Object.keys(parsed!).sort()).toEqual(
    ["bot", "detail", "expiresAt", "id", "method", "type"].sort(),
  );
});

test("an order for something that is not a decision is refused", () => {
  for (const raw of [
    null,
    "",
    "{}",
    JSON.stringify({ type: "approval", id: ID }),
    JSON.stringify({ type: "decide", decision: "once" }),
    JSON.stringify({ type: "decide", id: "bad id!", decision: "once" }),
    JSON.stringify({ type: "decide", id: "", decision: "once" }),
  ])
    expect(parseOrder(raw)).toBeNull();
});

test("capabilities carry what the computer offers, and only booleans", () => {
  const full = { type: "capabilities", ownerAccess: true, screen: true, botRuns: false } as const;
  expect(parseNotice(noticeText(full))).toEqual(full);
  expect(parseNotice(noticeText({ type: "capabilities", ownerAccess: true }))).toEqual({
    type: "capabilities",
    ownerAccess: true,
  });
  for (const bad of [
    { type: "capabilities", ownerAccess: true, screen: "yes" },
    { type: "capabilities", ownerAccess: true, botRuns: 1 },
  ])
    expect(parseNotice(JSON.stringify(bad))).toBeNull();
});

test("the run messages survive the trip", () => {
  const notices: DeviceNotice[] = [
    { type: "run_output", id: ID, chunk: "hello\n" },
    { type: "run_end", id: ID, exitCode: 0, truncated: false },
    { type: "run_end", id: ID, exitCode: 130, truncated: true },
    { type: "run_end", id: ID, exitCode: null, truncated: false },
    { type: "run_end", id: ID, exitCode: null, truncated: false, refused: "needs_confirm" },
  ];
  for (const n of notices) expect(parseNotice(noticeText(n))).toEqual(n);
  for (const o of [
    { type: "run_start", id: ID, command: "echo hi", confirmed: false },
    { type: "run_start", id: ID, command: "rm x", confirmed: true },
    { type: "run_cancel", id: ID },
  ] as const)
    expect(parseOrder(orderText(o))).toEqual(o);
});

test("a run notice or order that is not exactly right is refused", () => {
  const bad = [
    { type: "run_output", id: ID, chunk: "" },
    { type: "run_output", id: ID, chunk: "x".repeat(OWNER_LIMITS.chunk + 1) },
    { type: "run_output", id: "bad id!", chunk: "x" },
    { type: "run_output", id: ID },
    { type: "run_end", id: ID, exitCode: 1.5, truncated: false },
    { type: "run_end", id: ID, exitCode: "0", truncated: false },
    { type: "run_end", id: ID, exitCode: 2 ** 31, truncated: false },
    { type: "run_end", id: ID, exitCode: 0 },
    { type: "run_end", id: ID, exitCode: null, truncated: false, refused: "because" },
  ];
  for (const m of bad) expect(parseNotice(JSON.stringify(m))).toBeNull();
  const badOrders = [
    { type: "run_start", id: ID, command: "", confirmed: false },
    { type: "run_start", id: ID, command: "x".repeat(OWNER_LIMITS.command + 1), confirmed: false },
    { type: "run_start", id: ID, command: "ls" },
    { type: "run_start", id: ID, command: "ls", confirmed: "yes" },
    { type: "run_start", command: "ls", confirmed: false },
    { type: "run_cancel" },
  ];
  for (const m of badOrders) expect(parseOrder(JSON.stringify(m))).toBeNull();
});

test("a chunk of control characters still fits in one message after escaping", () => {
  const nasty = "\u0001".repeat(OWNER_LIMITS.chunk);
  const text = noticeText({ type: "run_output", id: ID, chunk: nasty });
  expect(text.length).toBeLessThan(32_768);
  expect(parseNotice(text)).toEqual({ type: "run_output", id: ID, chunk: nasty });
});

test("a bot's engine run: the start order carries a large command line, everything it sends back stays small", () => {
  const big = "x".repeat(200_000);
  const start = {
    type: "engine_start",
    id: "run-1",
    botId: ID,
    args: ["-p", "--model", "m", big],
  } satisfies DeviceOrder;
  expect(parseOrder(orderText(start))).toEqual(start);
  // Too many arguments, an argument too long, an empty list, a bad id, a non-string argument.
  const bad = (o: object) =>
    expect(
      parseOrder(
        JSON.stringify({ type: "engine_start", id: "run-1", botId: ID, args: ["-p"], ...o }),
      ),
    ).toBeNull();
  bad({ args: [] });
  bad({ args: Array.from({ length: ENGINE_LIMITS.args + 1 }, () => "a") });
  bad({ args: ["a".repeat(ENGINE_LIMITS.arg + 1)] });
  bad({ args: ["-p", 3] });
  bad({ botId: "../etc" });
  bad({ id: "" });
  // The big limit belongs to that one order: another order of that size is refused.
  expect(
    parseOrder(JSON.stringify({ type: "run_start", id: "r", command: big, confirmed: false })),
  ).toBeNull();
  expect(parseOrder(orderText({ type: "engine_cancel", id: "run-1" }))).toEqual({
    type: "engine_cancel",
    id: "run-1",
  });
  // What comes back.
  for (const n of [
    { type: "engine_out", id: "run-1", data: '{"type":"system"}\n' },
    { type: "engine_err", id: "run-1", data: "warning" },
    { type: "engine_end", id: "run-1", code: 0 },
    { type: "engine_end", id: "run-1", code: null, reason: "off" },
  ] as const)
    expect(parseNotice(noticeText(n))).toEqual(n);
  for (const n of [
    { type: "engine_out", id: "run-1", data: "a".repeat(OWNER_LIMITS.chunk + 1) },
    { type: "engine_out", id: "run-1", data: "" },
    { type: "engine_end", id: "run-1", code: 1.5 },
    { type: "engine_end", id: "run-1", code: 0, reason: "melted" },
  ])
    expect(parseNotice(JSON.stringify(n))).toBeNull();
});

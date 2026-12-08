import { orderText, type DeviceNotice, type MirroredApproval } from "@zetta/core/device-owner";
import { describe, expect, test } from "bun:test";
import {
  approvalSubject,
  createOwnerChannel,
  MAX_LIFETIME_MS,
  MAX_OPEN,
  parseApprovalSubject,
  type DeviceRef,
  type OwnerCards,
} from "./owner-channel";

const OWNER = "user-a";
const REF: DeviceRef = { id: "dev-1", ownerUserId: OWNER, name: "Work Mac", workspaceId: "ws-1" };
let clock = 1_000_000;

function setup() {
  clock = 1_000_000;
  const raised: string[] = [];
  const closed: [string, string][] = [];
  const sent: { deviceId: string; data: string }[] = [];
  let sendWorks = true;
  let failCards = false;
  let goneListener: (deviceId: string) => void = () => {};
  const cards: OwnerCards = {
    raise: async (_ref, a) => {
      if (failCards) throw new Error("db down");
      raised.push(a.id);
    },
    close: async (_ref, id, status) => {
      if (failCards) throw new Error("db down");
      closed.push([id, status]);
    },
  };
  const channel = createOwnerChannel({
    cards,
    now: () => clock,
    hub: {
      send: (deviceId, data) => (sendWorks ? (sent.push({ deviceId, data }), true) : false),
      onGone: (listener) => ((goneListener = listener), () => {}),
    },
  });
  return {
    channel,
    /** The hub says a device's connection ended. */
    hubGone: (deviceId: string) => goneListener(deviceId),
    raised,
    closed,
    sent,
    breakSend: () => (sendWorks = false),
    breakCards: () => (failCards = true),
  };
}

const approval = (id: string, over: Partial<MirroredApproval> = {}): DeviceNotice => ({
  type: "approval",
  id,
  method: "run",
  detail: "git status",
  bot: "Ops",
  expiresAt: clock + 120_000,
  ...over,
});
const on: DeviceNotice = { type: "capabilities", ownerAccess: true };
const off: DeviceNotice = { type: "capabilities", ownerAccess: false };

async function ready() {
  const s = setup();
  await s.channel.connected(REF);
  await s.channel.handle(REF.id, on);
  return s;
}

describe("owner channel", () => {
  test("a computer starts with no say: what it shows before it says so is ignored", async () => {
    const s = setup();
    await s.channel.connected(REF);
    expect(s.channel.ownerAccess(REF.id)).toBe(false);
    await s.channel.handle(REF.id, approval("a1"));
    expect(s.raised).toEqual([]);
    expect(s.channel.isOpen(REF.id, "a1")).toBe(false);
  });

  test("a request shown by a computer that takes answers becomes a card, once", async () => {
    const s = await ready();
    expect(s.channel.ownerAccess(REF.id)).toBe(true);
    await s.channel.handle(REF.id, approval("a1"));
    await s.channel.handle(REF.id, approval("a1"));
    expect(s.raised).toEqual(["a1"]);
    expect(s.channel.isOpen(REF.id, "a1")).toBe(true);
  });

  test("a message for a computer that is not connected here is ignored", async () => {
    const s = setup();
    await s.channel.handle("dev-unknown", on);
    await s.channel.handle("dev-unknown", approval("a1"));
    expect(s.raised).toEqual([]);
    expect(s.channel.ownerAccess("dev-unknown")).toBe(false);
  });

  test("the computer closing a request closes its card as resolved", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    await s.channel.handle(REF.id, { type: "approval_closed", id: "a1" });
    expect(s.closed).toEqual([["a1", "resolved"]]);
    expect(s.channel.isOpen(REF.id, "a1")).toBe(false);
    // Closing something that was never shown does nothing.
    await s.channel.handle(REF.id, { type: "approval_closed", id: "never" });
    expect(s.closed).toHaveLength(1);
  });

  test("the person's answer goes to their own computer, for a request that still waits", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    expect(s.channel.answer(OWNER, REF.id, "a1", "once")).toBe(true);
    expect(s.sent).toEqual([
      { deviceId: REF.id, data: orderText({ type: "decide", id: "a1", decision: "once" }) },
    ]);
    expect(s.channel.answer(OWNER, REF.id, "a1", "deny")).toBe(true);
  });

  test("nobody else can answer, and nothing that does not wait can be answered", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    expect(s.channel.answer("someone-else", REF.id, "a1", "once")).toBe(false);
    expect(s.channel.answer(OWNER, REF.id, "unknown", "once")).toBe(false);
    expect(s.channel.answer(OWNER, "dev-unknown", "a1", "once")).toBe(false);
    expect(s.sent).toEqual([]);
  });

  test("a request the computer would have refused by now cannot be answered", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    clock += 121_000;
    expect(s.channel.isOpen(REF.id, "a1")).toBe(false);
    expect(s.channel.answer(OWNER, REF.id, "a1", "once")).toBe(false);
  });

  test("an answer that cannot be sent says so", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    s.breakSend();
    expect(s.channel.answer(OWNER, REF.id, "a1", "once")).toBe(false);
  });

  test("the person taking the say back withdraws every card and stops all answers", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    await s.channel.handle(REF.id, approval("a2"));
    await s.channel.handle(REF.id, off);
    expect(s.closed.sort()).toEqual([
      ["a1", "cancelled"],
      ["a2", "cancelled"],
    ]);
    expect(s.channel.ownerAccess(REF.id)).toBe(false);
    expect(s.channel.answer(OWNER, REF.id, "a1", "once")).toBe(false);
    await s.channel.handle(REF.id, approval("a3"));
    expect(s.raised).toEqual(["a1", "a2"]);
  });

  test("when the connection ends everything it showed is withdrawn, and later messages are ignored", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    await s.channel.gone(REF.id);
    expect(s.closed).toEqual([["a1", "cancelled"]]);
    expect(s.channel.ownerAccess(REF.id)).toBe(false);
    await s.channel.handle(REF.id, approval("a2"));
    expect(s.raised).toEqual(["a1"]);
    // Ending twice is harmless.
    await s.channel.gone(REF.id);
    expect(s.closed).toHaveLength(1);
  });

  test("the hub saying a connection ended withdraws what it showed", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    s.hubGone(REF.id);
    await Bun.sleep(5);
    expect(s.closed).toEqual([["a1", "cancelled"]]);
    expect(s.channel.isOpen(REF.id, "a1")).toBe(false);
  });

  test("a new connection withdraws what the old one showed and starts with no say again", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("a1"));
    await s.channel.connected(REF);
    expect(s.closed).toEqual([["a1", "cancelled"]]);
    expect(s.channel.ownerAccess(REF.id)).toBe(false);
    expect(s.channel.isOpen(REF.id, "a1")).toBe(false);
  });

  test("a computer's claim about how long a request lives is not believed, and one already over is not shown", async () => {
    const s = await ready();
    await s.channel.handle(REF.id, approval("far", { expiresAt: clock + 10 * 60 * 60_000 }));
    expect(s.channel.isOpen(REF.id, "far")).toBe(true);
    clock += MAX_LIFETIME_MS + 1;
    expect(s.channel.isOpen(REF.id, "far")).toBe(false);
    await s.channel.handle(REF.id, approval("late", { expiresAt: clock - 1 }));
    expect(s.raised).toEqual(["far"]);
  });

  test("a computer cannot flood the person with requests", async () => {
    const s = await ready();
    for (let i = 0; i < MAX_OPEN + 5; i++) await s.channel.handle(REF.id, approval(`a${i}`));
    expect(s.raised).toHaveLength(MAX_OPEN);
    // One that ended makes room.
    await s.channel.handle(REF.id, { type: "approval_closed", id: "a0" });
    await s.channel.handle(REF.id, approval("again"));
    expect(s.raised).toHaveLength(MAX_OPEN + 1);
  });

  test("a database that fails does not break the channel", async () => {
    const s = await ready();
    s.breakCards();
    await s.channel.handle(REF.id, approval("a1"));
    await s.channel.handle(REF.id, { type: "approval_closed", id: "a1" });
    await s.channel.gone(REF.id);
    expect(s.channel.ownerAccess(REF.id)).toBe(false);
  });

  test("the card names its request by device and approval, and the name splits back", () => {
    const subject = approvalSubject("0192-device", "a1-b2");
    expect(parseApprovalSubject(subject)).toEqual({ deviceId: "0192-device", approvalId: "a1-b2" });
    for (const bad of [null, undefined, "", "nocolon", ":x", "x:"])
      expect(parseApprovalSubject(bad)).toBeNull();
  });
});

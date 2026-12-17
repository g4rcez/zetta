import { describe, expect, test } from "bun:test";
import {
  GENESIS_HASH,
  buildSeal,
  canonicalEvent,
  csvCell,
  generateSigningKey,
  sealHash,
  signText,
  verifyPack,
  type AuditEventRow,
  type AuditPack,
} from "./audit-seal";

const WS = "00000000-0000-7000-8000-000000000001";
const key = generateSigningKey();
const KEY_ID = "key-1";

const event = (n: number, day: string): AuditEventRow => ({
  id: `0190${String(n).padStart(4, "0")}-0000-7000-8000-000000000000`,
  workspaceId: WS,
  ownerUserId: "user-a",
  kind: "approval",
  outcome: "ok",
  botId: null,
  subjectId: `proposal-${n}`,
  detail: "approved",
  accountId: null,
  payerUserId: null,
  accountOwner: null,
  inputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  outputTokens: null,
  durationMs: null,
  ruleId: null,
  ruleDescription: null,
  createdAt: `${day}T10:00:0${n % 10}.000Z`,
});

/** Two sealed days, three events then two. */
function pack(): AuditPack {
  const day1 = [event(1, "2026-12-01"), event(2, "2026-12-01"), event(3, "2026-12-01")];
  const day2 = [event(4, "2026-12-02"), event(5, "2026-12-02")];
  const s1 = buildSeal({
    workspaceId: WS,
    seq: 1,
    periodStart: "2026-12-01T00:00:00.000Z",
    periodEnd: "2026-12-02T00:00:00.000Z",
    prevHash: GENESIS_HASH,
    events: day1,
    keyId: KEY_ID,
    sign: (m) => signText(key.privateKey, m),
  });
  const s2 = buildSeal({
    workspaceId: WS,
    seq: 2,
    periodStart: "2026-12-02T00:00:00.000Z",
    periodEnd: "2026-12-03T00:00:00.000Z",
    prevHash: s1.hash,
    events: day2,
    keyId: KEY_ID,
    sign: (m) => signText(key.privateKey, m),
  });
  return {
    version: 1,
    workspaceId: WS,
    range: { from: "2026-12-01T00:00:00.000Z", to: "2026-12-03T00:00:00.000Z" },
    generatedAt: "2026-12-04T00:00:00.000Z",
    events: [...day1, ...day2],
    seals: [s1, s2],
    keys: [{ id: KEY_ID, publicKey: key.publicKey }],
    manifest: { events: 5, seals: 2, firstSealHash: s1.hash, lastSealHash: s2.hash },
  };
}

const copy = (p: AuditPack): AuditPack => JSON.parse(JSON.stringify(p));
const codes = (p: AuditPack) => verifyPack(p).findings.map((f) => f.code);

describe("audit seals", () => {
  test("the hash does not depend on the order the events arrive in", () => {
    const p = pack();
    expect(sealHash(GENESIS_HASH, p.events.slice(0, 3).reverse())).toBe(
      sealHash(GENESIS_HASH, p.events.slice(0, 3)),
    );
  });

  test("a date and its ISO text seal the same", () => {
    const e = event(1, "2026-12-01");
    expect(canonicalEvent({ ...e, createdAt: new Date(e.createdAt as string) })).toBe(
      canonicalEvent(e),
    );
  });

  test("a good pack verifies", () => {
    const r = verifyPack(pack());
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
    expect(r.sealsChecked).toBe(2);
    expect(r.eventsChecked).toBe(5);
  });

  test("a pack that went through JSON still verifies", () => {
    expect(verifyPack(copy(pack())).ok).toBe(true);
  });

  test("a changed event is found", () => {
    const p = copy(pack());
    p.events[1]!.outcome = "denied";
    expect(codes(p)).toEqual(["event_changed"]);
  });

  test("a removed event is found", () => {
    const p = copy(pack());
    p.events.splice(1, 1);
    expect(codes(p)).toEqual(["event_missing"]);
  });

  test("an added event is found", () => {
    const p = copy(pack());
    p.events.push({ ...event(9, "2026-12-01"), id: "0190ffff-0000-7000-8000-000000000000" });
    expect(codes(p)).toEqual(["event_added"]);
  });

  test("a removed seal breaks the chain or leaves a gap", () => {
    const p = copy(pack());
    const s3 = buildSeal({
      workspaceId: WS,
      seq: 3,
      periodStart: "2026-12-03T00:00:00.000Z",
      periodEnd: "2026-12-04T00:00:00.000Z",
      prevHash: p.seals[1]!.hash,
      events: [],
      keyId: KEY_ID,
      sign: (m) => signText(key.privateKey, m),
    });
    p.seals.push(s3);
    p.seals.splice(1, 1);
    expect(codes(p)).toContain("gap");
  });

  test("a replaced seal that does not chain is found", () => {
    const p = copy(pack());
    p.seals[1]!.prevHash = "f".repeat(64);
    expect(codes(p)).toContain("seal_chain_broken");
  });

  test("the first seal must start from the genesis hash", () => {
    const p = copy(pack());
    p.seals[0]!.prevHash = "a".repeat(64);
    expect(codes(p)).toContain("seal_chain_broken");
  });

  test("a seal signed by another key is found", () => {
    const p = copy(pack());
    const other = generateSigningKey();
    p.keys = [{ id: KEY_ID, publicKey: other.publicKey }];
    expect(codes(p)).toEqual(["signature_bad", "signature_bad"]);
  });

  test("a seal that names an unknown key is found", () => {
    const p = copy(pack());
    p.keys = [];
    expect(codes(p)).toEqual(["key_unknown", "key_unknown"]);
  });

  test("moving a seal to another day breaks its signature", () => {
    const p = copy(pack());
    p.seals[0]!.periodStart = "2026-11-30T00:00:00.000Z";
    expect(codes(p)).toContain("signature_bad");
  });

  test("a seal whose events were pruned still checks its chain and signature", () => {
    const p = copy(pack());
    p.events = p.events.filter((e) => !String(e.createdAt).startsWith("2026-12-01"));
    p.seals[0]!.eventsPrunedAt = "2026-12-20T00:00:00.000Z";
    expect(verifyPack(p).ok).toBe(true);
  });

  test("an event newer than the last seal is reported but does not fail the pack", () => {
    const p = copy(pack());
    p.events.push(event(7, "2026-12-03"));
    const r = verifyPack(p);
    expect(r.ok).toBe(true);
    expect(r.findings.map((f) => f.code)).toEqual(["event_unsealed"]);
  });

  test("events of another workspace are ignored", () => {
    const p = copy(pack());
    p.events.push({
      ...event(8, "2026-12-01"),
      workspaceId: "00000000-0000-7000-8000-000000000002",
    });
    expect(verifyPack(p).ok).toBe(true);
  });
});

describe("csvCell", () => {
  test("a leading formula character is made text", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@cmd")).toBe("'@cmd");
  });
  test("commas, quotes and line breaks are quoted", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
  });
  test("empty and dates", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(new Date("2026-12-01T00:00:00Z"))).toBe("2026-12-01T00:00:00.000Z");
  });
});

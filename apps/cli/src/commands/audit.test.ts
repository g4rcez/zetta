import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GENESIS_HASH,
  buildSeal,
  generateSigningKey,
  signText,
  type AuditEventRow,
  type AuditPack,
} from "@zetta/core/audit-seal";
import { main } from "../cli";
import { runAudit } from "./audit";

const WS = "00000000-0000-7000-8000-000000000001";
const key = generateSigningKey();

const event = (n: number): AuditEventRow => ({
  id: `0190000${n}-0000-7000-8000-000000000000`,
  workspaceId: WS,
  ownerUserId: "user-a",
  kind: "approval",
  outcome: "ok",
  botId: null,
  subjectId: `card-${n}`,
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
  createdAt: `2026-12-01T10:00:0${n}.000Z`,
});

function pack(): AuditPack {
  const events = [event(1), event(2)];
  const seal = buildSeal({
    workspaceId: WS,
    seq: 1,
    periodStart: "2026-12-01T00:00:00.000Z",
    periodEnd: "2026-12-02T00:00:00.000Z",
    prevHash: GENESIS_HASH,
    events,
    keyId: "k1",
    sign: (m) => signText(key.privateKey, m),
  });
  return {
    version: 1,
    workspaceId: WS,
    range: { from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" },
    generatedAt: "2026-12-03T00:00:00.000Z",
    events,
    seals: [seal],
    keys: [{ id: "k1", publicKey: key.publicKey }],
    manifest: { events: 2, seals: 1, firstSealHash: seal.hash, lastSealHash: seal.hash },
  };
}

const run = async (args: string[], file?: string) => {
  const said: string[] = [];
  const status = await runAudit(args, (l) => said.push(l), file ? async () => file : undefined);
  return { status, text: said.join("\n") };
};

describe("zetta audit verify", () => {
  test("an intact pack exits 0", async () => {
    const { status, text } = await run(["verify", "pack.json"], JSON.stringify(pack()));
    expect(status).toBe(0);
    expect(text).toContain("1 seals and 2 events checked.");
    expect(text).toContain("The pack is intact.");
  });

  test("a changed event exits 1 and names the finding", async () => {
    const p = pack();
    p.events[0]!.outcome = "denied";
    const { status, text } = await run(["verify", "pack.json"], JSON.stringify(p));
    expect(status).toBe(1);
    expect(text).toContain("event_changed");
    expect(text).toContain("does NOT match");
  });

  test("a removed event exits 1", async () => {
    const p = pack();
    p.events.pop();
    expect((await run(["verify", "pack.json"], JSON.stringify(p))).status).toBe(1);
  });

  test("an event newer than the last seal is listed and does not fail", async () => {
    const p = pack();
    p.events.push({ ...event(3), createdAt: "2026-12-05T10:00:00.000Z" });
    const { status, text } = await run(["verify", "pack.json"], JSON.stringify(p));
    expect(status).toBe(0);
    expect(text).toContain("not sealed yet");
  });

  test("a file that is not a pack exits 2", async () => {
    expect((await run(["verify", "x.json"], "not json")).status).toBe(2);
    expect((await run(["verify", "x.json"], JSON.stringify({ hello: 1 }))).status).toBe(2);
    expect(
      (await run(["verify", "x.json"], JSON.stringify({ ...pack(), seals: [{}] }))).status,
    ).toBe(1);
  });

  test("a missing file exits 2 and no file argument shows the help", async () => {
    const said: string[] = [];
    const status = await runAudit(["verify", "/no/such/file.json"], (l) => said.push(l));
    expect(status).toBe(2);
    expect((await run(["verify"])).status).toBe(1);
    expect((await run([])).text).toStartWith("Usage: zetta audit verify <file>");
  });

  test("it is a command of zetta, and reads a file from disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zetta-audit-"));
    try {
      const file = join(dir, "pack.json");
      writeFileSync(file, JSON.stringify(pack()));
      const said: string[] = [];
      expect(await main(["audit", "verify", file], (l) => said.push(l))).toBe(0);
      expect(said.join("\n")).toContain("intact");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

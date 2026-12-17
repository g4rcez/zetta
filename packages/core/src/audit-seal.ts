/**
 * Tamper evidence for the activity trail (docs/operations/governance.md). Each closed UTC day of a workspace's `audit_event` rows is
 * sealed: the day's events, in id order, are hashed together with the previous seal's hash, and the result is signed with the
 * installation's Ed25519 key. A pack that holds the events, the seals and the public key can be checked by anyone, offline, with
 * `verifyPack`: the server and the `zetta audit verify` command run this same code.
 *
 * Server and command line only: it reads `node:crypto`, so the web app must not import it.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";

/** The hash a workspace's first seal chains to. */
export const GENESIS_HASH = "0".repeat(64);
const DOMAIN = "zetta-audit-seal-v1";

/** One `audit_event` row as it is sealed and exported. Dates arrive as `Date` from the database and as ISO text from a pack. */
export type AuditEventRow = {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  kind: string;
  outcome: string;
  botId: string | null;
  subjectId: string | null;
  detail: string | null;
  accountId: string | null;
  payerUserId: string | null;
  accountOwner: string | null;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  durationMs: number | null;
  ruleId: string | null;
  ruleDescription: string | null;
  createdAt: string | Date;
};

export type AuditSealRow = {
  workspaceId: string;
  seq: number;
  /** The day sealed: `periodStart` inclusive, `periodEnd` exclusive, both ISO UTC. */
  periodStart: string;
  periodEnd: string;
  firstEventId: string | null;
  lastEventId: string | null;
  eventCount: number;
  prevHash: string;
  hash: string;
  signature: string;
  keyId: string;
  /** Set when retention removed this seal's events. The chain and signature still verify; the events cannot be recomputed. */
  eventsPrunedAt?: string | null;
};

export type AuditPublicKey = { id: string; publicKey: string };

export type AuditPack = {
  version: 1;
  workspaceId: string;
  /** The range asked for, widened to whole sealed days. */
  range: { from: string; to: string };
  generatedAt: string;
  events: AuditEventRow[];
  seals: AuditSealRow[];
  keys: AuditPublicKey[];
  /** Approval decisions in range, for the reader; not sealed. */
  approvals?: unknown[];
  /** Installation-level identity events, root exports only; not sealed. */
  installation?: unknown[];
  manifest: {
    events: number;
    seals: number;
    firstSealHash: string | null;
    lastSealHash: string | null;
  };
};

const iso = (d: string | Date) => new Date(d).toISOString();

/** The fixed text one event is sealed as: an array in a fixed order, so no key order or extra field can change it. */
export function canonicalEvent(e: AuditEventRow): string {
  return JSON.stringify([
    e.id,
    e.workspaceId,
    e.ownerUserId,
    e.kind,
    e.outcome,
    e.botId ?? null,
    e.subjectId ?? null,
    e.detail ?? null,
    e.accountId ?? null,
    e.payerUserId ?? null,
    e.accountOwner ?? null,
    e.inputTokens ?? null,
    e.cacheReadTokens ?? null,
    e.cacheWriteTokens ?? null,
    e.outputTokens ?? null,
    e.durationMs ?? null,
    e.ruleId ?? null,
    e.ruleDescription ?? null,
    iso(e.createdAt),
  ]);
}

/** Events in the order they are sealed. Ids are UUID v7, so id order is creation order. */
export const sealOrder = <T extends { id: string }>(events: readonly T[]): T[] =>
  [...events].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** SHA-256 over the domain, the previous hash and every event, each length-prefixed so no event can borrow bytes from its neighbour. */
export function sealHash(prevHash: string, events: readonly AuditEventRow[]): string {
  const h = createHash("sha256");
  h.update(`${DOMAIN}\n${prevHash}\n`);
  for (const e of sealOrder(events)) {
    const text = canonicalEvent(e);
    h.update(`${Buffer.byteLength(text)}:${text}\n`);
  }
  return h.digest("hex");
}

/** What the signature covers: the hash, and the workspace, number and day it belongs to. */
export const sealMessage = (
  s: Pick<AuditSealRow, "workspaceId" | "seq" | "periodStart" | "periodEnd" | "hash">,
) => `${DOMAIN}:${s.workspaceId}:${s.seq}:${iso(s.periodStart)}:${iso(s.periodEnd)}:${s.hash}`;

/** A new signing key: the public half as base64 SPKI, the private half as base64 PKCS8. */
export function generateSigningKey(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  };
}

export function signText(privateKey: string, text: string): string {
  const key = createPrivateKey({
    key: Buffer.from(privateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  return sign(null, Buffer.from(text), key).toString("base64");
}

export function verifyText(publicKey: string, text: string, signature: string): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64"),
      format: "der",
      type: "spki",
    });
    return verify(null, Buffer.from(text), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

/** A seal before it is signed: what the signature covers is `sealMessage` of this. */
export type PreparedSeal = Omit<AuditSealRow, "signature" | "keyId">;

/** Hashes the events of one period into the next seal. The caller gives `seq` and `prevHash` from the last seal (or 1 and `GENESIS_HASH`). */
export function prepareSeal(input: {
  workspaceId: string;
  seq: number;
  periodStart: string | Date;
  periodEnd: string | Date;
  prevHash: string;
  events: readonly AuditEventRow[];
}): PreparedSeal {
  const ordered = sealOrder(input.events);
  return {
    workspaceId: input.workspaceId,
    seq: input.seq,
    periodStart: iso(input.periodStart),
    periodEnd: iso(input.periodEnd),
    firstEventId: ordered[0]?.id ?? null,
    lastEventId: ordered.at(-1)?.id ?? null,
    eventCount: ordered.length,
    prevHash: input.prevHash,
    hash: sealHash(input.prevHash, ordered),
  };
}

/** `prepareSeal` and the signature, for a signer that answers at once (tests, and code that holds the key itself). */
export function buildSeal(
  input: Parameters<typeof prepareSeal>[0] & {
    keyId: string;
    /** Signs the seal's message. */
    sign: (message: string) => string;
  },
): AuditSealRow {
  const { keyId, sign, ...rest } = input;
  const seal = prepareSeal(rest);
  return { ...seal, keyId, signature: sign(sealMessage(seal)) };
}

export type FindingCode =
  /** Fewer events in the pack for a sealed day than the seal counted. */
  | "event_missing"
  /** More events in the pack for a sealed day than the seal counted. */
  | "event_added"
  /** The same number of events, but their content no longer matches the seal. */
  | "event_changed"
  /** A seal does not chain to the one before it (a seal was removed, replaced or reordered). */
  | "seal_chain_broken"
  /** The seal numbers skip one. */
  | "gap"
  | "signature_bad"
  | "key_unknown"
  /** An event in the pack falls outside every seal's day. Reported for information: it is not sealed yet. */
  | "event_unsealed";

export type Finding = { code: FindingCode; seq?: number; message: string; eventId?: string };

export type VerifyResult = {
  /** True when no finding is a failure. `event_unsealed` alone does not fail a pack. */
  ok: boolean;
  findings: Finding[];
  sealsChecked: number;
  eventsChecked: number;
};

/**
 * Checks a pack from nothing but itself: the chain, every signature, and every sealed day's events against its seal. A pack may start
 * mid-chain; its first seal's `prevHash` is then taken as given (and must be the genesis hash when its number is 1).
 */
export function verifyPack(pack: AuditPack): VerifyResult {
  const findings: Finding[] = [];
  const keys = new Map(pack.keys.map((k) => [k.id, k.publicKey]));
  const seals = [...pack.seals].sort((a, b) => a.seq - b.seq);
  const events = pack.events.filter((e) => e.workspaceId === pack.workspaceId);
  const covered = new Set<string>();
  let eventsChecked = 0;
  for (let i = 0; i < seals.length; i++) {
    const s = seals[i]!;
    const before = seals[i - 1];
    if (s.workspaceId !== pack.workspaceId) {
      findings.push({
        code: "seal_chain_broken",
        seq: s.seq,
        message: `Seal ${s.seq} belongs to another workspace.`,
      });
      continue;
    }
    if (before) {
      if (s.seq !== before.seq + 1)
        findings.push({
          code: "gap",
          seq: s.seq,
          message: `Seals ${before.seq} and ${s.seq} are not consecutive.`,
        });
      else if (s.prevHash !== before.hash)
        findings.push({
          code: "seal_chain_broken",
          seq: s.seq,
          message: `Seal ${s.seq} does not chain to seal ${before.seq}.`,
        });
    } else if (s.seq === 1 && s.prevHash !== GENESIS_HASH) {
      findings.push({
        code: "seal_chain_broken",
        seq: s.seq,
        message: "The first seal does not start from the genesis hash.",
      });
    }
    const key = keys.get(s.keyId);
    if (!key)
      findings.push({
        code: "key_unknown",
        seq: s.seq,
        message: `Seal ${s.seq} names a key the pack does not hold.`,
      });
    else if (!verifyText(key, sealMessage(s), s.signature))
      findings.push({
        code: "signature_bad",
        seq: s.seq,
        message: `The signature of seal ${s.seq} is not valid.`,
      });
    const start = Date.parse(s.periodStart);
    const end = Date.parse(s.periodEnd);
    const day = events.filter((e) => {
      const t = Date.parse(iso(e.createdAt));
      return t >= start && t < end;
    });
    for (const e of day) covered.add(e.id);
    // Retention removed these events on purpose; the chain and signature above are all that can be checked.
    if (s.eventsPrunedAt) continue;
    eventsChecked += day.length;
    if (day.length < s.eventCount)
      findings.push({
        code: "event_missing",
        seq: s.seq,
        message: `Seal ${s.seq} counted ${s.eventCount} events; the pack holds ${day.length}.`,
      });
    else if (day.length > s.eventCount)
      findings.push({
        code: "event_added",
        seq: s.seq,
        message: `Seal ${s.seq} counted ${s.eventCount} events; the pack holds ${day.length}.`,
      });
    else if (sealHash(s.prevHash, day) !== s.hash)
      findings.push({
        code: "event_changed",
        seq: s.seq,
        message: `The events of seal ${s.seq} no longer match its hash.`,
      });
  }
  for (const e of events)
    if (!covered.has(e.id))
      findings.push({
        code: "event_unsealed",
        eventId: e.id,
        message: "This event is newer than the last seal, or outside every sealed day.",
      });
  const failed = findings.some((f) => f.code !== "event_unsealed");
  return { ok: !failed, findings, sealsChecked: seals.length, eventsChecked };
}

/** A CSV cell, safe to open in a spreadsheet: quoted, and a leading `= + - @` (or tab or carriage return) gets a `'` so it is read as text. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

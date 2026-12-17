import { queryOptions } from "@tanstack/react-query";

import { serverOrigin } from "@/lib/server-origin";
import { call } from "../chat/chat-client";

/** What GET /api/audit/status sends (apps/server/src/modules/audit/export.ts). */
export type AuditStatus = {
  sealedThrough: string | null;
  lastSealSeq: number;
  lastSealHash: string | null;
  lastSealedAt: string | null;
  eventsNotSealedYet: number;
};

export type AuditKeyInfo = { keys: { id: string; publicKey: string }[]; activeId: string };

export const FINDING_CODES = [
  "event_missing",
  "event_added",
  "event_changed",
  "seal_chain_broken",
  "gap",
  "signature_bad",
  "key_unknown",
  "event_unsealed",
] as const;
export type FindingCode = (typeof FINDING_CODES)[number];

export type VerifyResult = {
  ok: boolean;
  findings: { code: FindingCode; seq?: number; message: string }[];
  sealsChecked: number;
  eventsChecked: number;
};

export const governanceQueries = {
  status: () =>
    queryOptions({
      queryKey: ["audit", "status"],
      queryFn: async () => (await call<{ status: AuditStatus }>("/api/audit/status")).status,
    }),
  key: () =>
    queryOptions({
      queryKey: ["audit", "key"],
      queryFn: () => call<AuditKeyInfo>("/api/audit/key"),
    }),
};

/** The export as a file the server sends as an attachment. */
export const exportUrl = (bounds: { from: string; to: string }, format: "json" | "csv") =>
  new URL(
    `/api/audit/export?${new URLSearchParams({ from: bounds.from, to: bounds.to, format })}`,
    serverOrigin(),
  ).href;

/** Sends a pack to be checked. The server runs the same check as `zetta audit verify`. */
export const verifyPackFile = async (pack: unknown) =>
  (await call<{ result: VerifyResult }>("/api/audit/verify", "POST", pack as object)).result;

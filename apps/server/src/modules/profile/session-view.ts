import type { SessionClient } from "@zetta/core/session-client";
import { describeUserAgent, type DeviceForm } from "@zetta/core/user-agent";
import { isOnline } from "../events/presence";

/**
 * One place the person is signed in. `device` says whether it is the browser that asked. The session token is never part of it.
 * `browser`, `os` and `form` are read from the user-agent text when the list is built, so a better parser fixes old sessions too.
 */
export type SessionRow = {
  id: string;
  device: "this" | "other";
  client: SessionClient;
  userAgent: string | null;
  ipAddress: string | null;
  browser: string | null;
  os: string | null;
  form: DeviceForm;
  createdAt: Date;
  lastActiveAt: Date | null;
  /** The live channel is open for it right now (or it is the browser asking). */
  online: boolean;
};

export type RawSession = {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  client: SessionClient;
  lastActiveAt: Date | null;
};

export function sessionView(raw: RawSession, currentId: string | undefined, now: Date): SessionRow {
  const { browser, os, form } = describeUserAgent(raw.userAgent);
  const device = raw.id === currentId ? "this" : "other";
  return {
    id: raw.id,
    device,
    client: raw.client,
    userAgent: raw.userAgent,
    ipAddress: raw.ipAddress,
    browser: browser ?? null,
    os: os ?? null,
    form,
    createdAt: raw.createdAt,
    lastActiveAt: raw.lastActiveAt,
    // The browser that is asking is online by definition, even before its own live channel has opened.
    online: device === "this" || isOnline(raw.lastActiveAt, now),
  };
}

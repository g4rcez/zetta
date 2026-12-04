import { queryOptions } from "@tanstack/react-query";
import { useEffect } from "react";

import { call, chatClient, errorMessage } from "../chat/chat-client";
import { pollEvery, STATIC } from "@/lib/query-policy";
import type { EngineSetup, EngineSource } from "@zetta/core/engine-install";

/** Shows a failed load once per error, through the page's own error handler. */
export function useLoadError(
  error: unknown,
  onError: (message: string) => void,
  format: (e: unknown) => string = errorMessage,
) {
  useEffect(() => {
    if (error) onError(format(error));
    // `onError` is usually an inline function; the message only matters when the error changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
}

/** What drives a computer: cua (the default) or agent-desktop. An administrator decides which are offered (Studio > Server settings, `vmDrivers`). */
export type ComputerDriver = "cua" | "agent-desktop";
/** The system a container computer runs. */
export type ComputerOsId = "debian" | "ubuntu";
/** One entry of the list a person picks from: every system, with whether it can be created and why not. */
export type ComputerOsOption = {
  id: string;
  family: "linux" | "windows" | "macos";
  label: string;
  browser: boolean;
  available: boolean;
  note?: string;
};
export type Vm = {
  id: string;
  name: string;
  kind: "default" | "extra";
  /** "cua" is a computer on another machine that runs cua-spacesd; it has no container and no VNC view here. */
  target: "vm" | "local" | "cua";
  /** Where a remote computer listens (https address, no secret). */
  endpoint?: string | null;
  driver: ComputerDriver;
  os: ComputerOsId;
  purpose: string | null;
  createdByBotId: string | null;
  status: "stopped" | "running" | "failed";
  control: "agent" | "human";
  epoch: number;
  keyboard?: string;
};
/** A remote machine a bot reaches through the server. The key or password is stored encrypted and never comes back. */
export type MachineKind = "ssh" | "sftp" | "ftp";
export type Machine = {
  id: string;
  name: string;
  kind: MachineKind;
  host: string;
  port: number;
  username: string;
  /** SHA256 fingerprint of the pinned host key (ssh, sftp). */
  fingerprint: string | null;
  /** The bots that may use this machine. None means no bot can. */
  botIds: string[];
  createdAt: string;
};
/** A computer paired through the Zetta desktop app: it connects to this server, and the bots you share it with can run work on it. */
export type Device = {
  id: string;
  name: string;
  platform: "darwin" | "linux" | "win32";
  online: boolean;
  lastSeenAt: string | null;
  botIds: string[];
  createdAt: string;
};
export type HostKeyCandidate = { key: string; type: string; fingerprint: string };
export type ComputerSession = { profile: string; control: "agent" | "human"; url: string };
export type ComputerProfile = {
  name: string;
  mode: "dedicated" | "shared";
  /** "own": the person's running browser on its DevTools port (local install). */
  kind?: "isolated" | "own";
  cdpPort?: number | null;
  revoked: boolean;
};
export type ComputerCapabilities = {
  browser: boolean;
  /** This install may use the person's own browser (local install only). */
  ownBrowser?: boolean;
  desktop: boolean;
  desktopBackend?: string | null;
  /** Drivers offered per kind of computer. */
  targets?: { vm: ComputerDriver[]; local: ComputerDriver[]; cua?: ComputerDriver[] };
  os?: ComputerOsOption[];
  note?: string;
};

/** Keys nest under `["computer"]`: invalidate the prefix after a write. */
export const computerQueries = {
  vms: () =>
    queryOptions({
      queryKey: ["computer", "vms"],
      queryFn: () => call<{ vms: Vm[] }>("/api/computer/vms").then((r) => r.vms),
    }),
  machines: () =>
    queryOptions({
      queryKey: ["computer", "machines"],
      queryFn: () =>
        call<{ machines: Machine[] }>("/api/computer/machines").then((r) => r.machines),
    }),
  devices: () =>
    queryOptions({
      queryKey: ["computer", "devices"],
      queryFn: () => call<{ devices: Device[] }>("/api/devices").then((r) => r.devices),
      // Who is online changes by itself: look again now and then while the page is open.
      refetchInterval: 15_000,
    }),
  sessions: () =>
    queryOptions({
      queryKey: ["computer", "sessions"],
      queryFn: () =>
        call<{ sessions: ComputerSession[] }>("/api/computer/sessions").then((r) => r.sessions),
    }),
  profiles: () =>
    queryOptions({
      queryKey: ["computer", "profiles"],
      queryFn: () =>
        call<{ profiles: ComputerProfile[] }>("/api/computer/profiles").then((r) => r.profiles),
    }),
  capabilities: () =>
    queryOptions({
      queryKey: ["computer", "capabilities"],
      queryFn: () => call<ComputerCapabilities>("/api/computer/capabilities"),
    }),
};

export const connectionsQueries = {
  list: () =>
    queryOptions({ queryKey: ["connections"], queryFn: () => chatClient.connections(), ...STATIC }),
};

export type Harness = {
  harness: string;
  label: string;
  installed: boolean;
  version?: string | null;
  status: "ready" | "not_installed" | "needs_login" | "installed";
  perUserLogin: boolean;
  guidance?: string;
  /** Where the program comes from, when it is installed. */
  source?: EngineSource | null;
  /** How to put it in place, when it is not. */
  setup?: EngineSetup | null;
};
export const harnessQueries = {
  list: () =>
    queryOptions({
      queryKey: ["harnesses"],
      queryFn: () => call<{ harnesses: Harness[] }>("/api/harnesses").then((r) => r.harnesses),
      // While one downloads, look again until it is there or it failed.
      refetchInterval: (query) =>
        pollEvery(
          2_000,
          false,
          query.state.data?.some((h) => h.setup?.phase === "installing") ?? false,
        ),
    }),
};

export const DECISIONS_STATUS = ["decisions", "status"];
/** The Laya model loads in the background. Callers that wait for it add `refetchInterval`. */
export const decisionsQueries = {
  status: () =>
    queryOptions({
      queryKey: DECISIONS_STATUS,
      queryFn: () => call<{ state: string; variant?: string }>("/api/decisions/status"),
    }),
};

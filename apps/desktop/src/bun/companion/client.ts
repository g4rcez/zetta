import { t } from "../../i18n";
import {
  MIRRORED_METHODS,
  noticeText,
  OWNER_LIMITS,
  parseOrder,
  type DeviceNotice,
  type DeviceOrder,
  type EngineReason,
  type MirroredMethod,
} from "@zetta/core/device-owner";
import { guardedWords as guardedIn } from "@zetta/core/guarded-words";
import { hostname as osHostname } from "node:os";
import type { Registry } from "../registry";
import type { TokenStore } from "../token-store";
import type { EngineRunner } from "./engine";
import { listFolder, runCommand, streamCommand } from "./exec";
import type { Approvals, PendingApproval } from "./approvals";
import { guardedWords, type Grants } from "./policy";
import type { ScreenCapture } from "./screen";
import type { SiteGrants } from "./sites";
import type { TunnelConnection, Tunnels } from "./tunnel";

/** The part of a WebSocket the client uses; tests replace it. */
export type SocketLike = {
  send(data: string | Uint8Array): void;
  close(): void;
  /** Binary frames (tunnel data) arrive as ArrayBuffer. */
  binaryType?: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
};
export type SocketFactory = (url: string, credential: string) => SocketLike;

const bunSocket: SocketFactory = (url, credential) => {
  const socket = new WebSocket(url, {
    headers: { authorization: `Bearer ${credential}` },
  } as never);
  socket.binaryType = "arraybuffer";
  return socket as unknown as SocketLike;
};

export type CompanionState = {
  /** The person turned sharing on for this server. */
  enabled: boolean;
  /** The server holds a live connection from this computer. */
  connected: boolean;
  paused: boolean;
  /** The person's other devices signed in to that server may answer what waits here (off unless they turned it on). */
  ownerAccess: boolean;
  /** The person let this computer run the bots of that server (off unless they turned it on). */
  botRuns: boolean;
};

/** A name the server accepts (`[letters digits space . _ -]`, 60 at most), from this computer's host name. */
export function deviceNameFrom(host: string): string {
  const cleaned = host
    .replace(/\.local$/i, "")
    .replace(/[^\p{L}\p{N} ._-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return cleaned || t("app.myComputer");
}

export type CompanionDeps = {
  registry: Registry;
  tokens: TokenStore;
  grants: Grants;
  approvals: Approvals;
  /** Carries connections for a server's bots (a site that blocks the server's address). Without it the computer offers none. */
  tunnels?: Tunnels;
  /** The sites the person allowed; forgotten with the server's sharing. */
  sites?: SiteGrants;
  /** An access token that is good now for a server, or null. Needed once, to pair. */
  accessToken(serverId: string): Promise<string | null>;
  fetcher?: typeof fetch;
  socket?: SocketFactory;
  hostname?: () => string;
  platform?: () => string;
  run?: typeof runCommand;
  list?: typeof listFolder;
  /** Runs a command the person started from another device, handing over what it prints as it goes. */
  stream?: typeof streamCommand;
  /** Runs a bot's engine on this computer. Without it the computer refuses bot runs. */
  engine?: EngineRunner | null;
  /** Shows this computer's screen to the person's other devices. Without it the computer says it cannot. */
  screen?: ScreenCapture | null;
  sleep?: (ms: number) => Promise<void>;
  pingMs?: number;
  /** A request needs the person: bring the window forward. */
  attention?: () => void;
  onChange?: () => void;
};

const toSocketUrl = (apiOrigin: string) =>
  `${apiOrigin.replace(/^http/, "ws")}/api/devices/connect`;

/**
 * Lets a remote Zetta server's bots work on this computer, with the person here in charge.
 * - Sharing is a choice per server. Turning it on pairs this computer (once, with the sign-in the app already has) and opens a connection
 *   to the server; the server sends requests, never the other way round, and nothing is reachable from outside.
 * - Every request is checked here, not trusted from the server: a bot the person has not allowed asks first, deletes/root/mail always ask,
 *   and a request nobody answers is refused. Pausing refuses everything and drops the connections.
 */
export function createCompanion(deps: CompanionDeps) {
  const { registry, tokens, grants, approvals, fetcher = fetch, socket: open = bunSocket } = deps;
  const run = deps.run ?? runCommand;
  const stream = deps.stream ?? streamCommand;
  const list = deps.list ?? listFolder;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const hostnameOf = deps.hostname ?? osHostname;
  const platformOf = deps.platform ?? (() => process.platform);
  const live = new Map<
    string,
    {
      socket: SocketLike;
      ping: ReturnType<typeof setInterval> | undefined;
      tunnel: TunnelConnection | undefined;
    }
  >();
  /** Servers whose connection is open right now. */
  const up = new Set<string>();
  /** Servers whose connection should be kept up (sharing on, not paused). */
  const wanted = new Set<string>();
  let paused = false;
  const changed = () => deps.onChange?.();

  /** Whether the person let their other devices answer what waits here, for this server. */
  const ownerAccess = (serverId: string) => tokens.getDevice(serverId)?.ownerAccess === true;
  /** Whether the person let this computer run the bots of that server. */
  const botRuns = (serverId: string) => tokens.getDevice(serverId)?.botRuns === true;
  /** Whether what waits for a server may be shown to, and answered from, that server's owner's other devices right now. */
  const mirroring = (serverId: string) =>
    ownerAccess(serverId) && up.has(serverId) && wanted.has(serverId) && !paused;
  const send = (socket: SocketLike, notice: DeviceNotice) => {
    try {
      socket.send(noticeText(notice));
    } catch {}
  };
  /**
   * What the server may show of a waiting request: only what a person at this computer would read in the window. Guarded requests (deletes,
   * root, mail) are never shown outside the computer: they are answered here or not at all. A request that names no server stays here.
   */
  const mirrored = (item: PendingApproval, expiresAt: number): DeviceNotice | null => {
    if (!item.serverId || item.guarded.length || !item.detail || !item.bot) return null;
    if (!(MIRRORED_METHODS as readonly string[]).includes(item.method)) return null;
    return {
      type: "approval",
      id: item.id,
      method: item.method as MirroredMethod,
      detail: item.detail,
      bot: item.bot,
      expiresAt,
    };
  };
  /** Tells a server what waits for it now: once when its owner turns the switch on or the connection opens. */
  const showPending = (serverId: string, socket: SocketLike) => {
    for (const item of approvals.list()) {
      if (item.serverId !== serverId) continue;
      const expiresAt = approvals.expiresAt(item.id);
      const notice = expiresAt === undefined ? null : mirrored(item, expiresAt);
      if (notice) send(socket, notice);
    }
  };
  approvals.subscribe((event) => {
    const serverId = event.item.serverId;
    const record = serverId ? live.get(serverId) : undefined;
    if (!serverId || !record || !mirroring(serverId)) return;
    if (event.type === "closed")
      send(record.socket, { type: "approval_closed", id: event.item.id });
    else {
      const notice = mirrored(event.item, event.expiresAt);
      if (notice) send(record.socket, notice);
    }
  });
  /**
   * The server's answer to a request it was shown. It counts only while the switch is on, only for a request that was shown to this very
   * server, and only as "once" or "deny": "always" changes what runs without asking and stays a choice made at the computer.
   */
  function answer(serverId: string, order: { id: string; decision: "once" | "deny" }) {
    if (!mirroring(serverId)) return;
    const item = approvals.list().find((a) => a.id === order.id);
    if (!item || item.serverId !== serverId || item.guarded.length) return;
    approvals.decide(order.id, order.decision);
  }

  /** Commands the person started from another device and that are running now, by `serverId:runId`. */
  const runs = new Map<string, AbortController>();
  const MAX_RUNS = 3;
  const runsOf = (serverId: string) => [...runs.keys()].filter((k) => k.startsWith(`${serverId}:`));
  /** Stops what the person's other devices started (sharing ended, the connection dropped, the switch went off, the app is quitting). */
  const stopRuns = (serverId: string) => {
    for (const key of runsOf(serverId)) runs.get(key)?.abort();
  };
  const endNotice = (
    id: string,
    over: {
      exitCode?: number | null;
      truncated?: boolean;
      refused?: "off" | "needs_confirm" | "busy";
    },
  ): DeviceNotice => ({
    type: "run_end",
    id,
    exitCode: over.exitCode ?? null,
    truncated: over.truncated ?? false,
    ...(over.refused && { refused: over.refused }),
  });
  /**
   * A command the person started from another device. It runs only while the switch is on, a guarded command (deletes, root, mail) only
   * with the person's explicit confirmation, at most a few at a time, and it stops when sharing does. This check is made here again, whatever
   * the server already checked: the server is not trusted to have asked.
   */
  function startRun(
    serverId: string,
    socket: SocketLike,
    order: Extract<DeviceOrder, { type: "run_start" }>,
  ) {
    const key = `${serverId}:${order.id}`;
    if (runs.has(key)) return;
    if (!mirroring(serverId)) return send(socket, endNotice(order.id, { refused: "off" }));
    if (guardedIn(order.command).length && !order.confirmed)
      return send(socket, endNotice(order.id, { refused: "needs_confirm" }));
    if (runsOf(serverId).length >= MAX_RUNS)
      return send(socket, endNotice(order.id, { refused: "busy" }));
    const controller = new AbortController();
    runs.set(key, controller);
    changed();
    // What it prints leaves in pieces that fit a message, a few times a second at most: a chatty command is not a message per line.
    let waiting = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      while (waiting) {
        const chunk = waiting.slice(0, OWNER_LIMITS.chunk);
        waiting = waiting.slice(chunk.length);
        send(socket, { type: "run_output", id: order.id, chunk });
      }
    };
    stream(order.command, {
      signal: controller.signal,
      onChunk: (text) => {
        waiting += text;
        if (waiting.length >= OWNER_LIMITS.chunk) flush();
        else timer ??= setTimeout(flush, 40);
      },
    })
      .then(
        (r) => (flush(), send(socket, endNotice(order.id, r))),
        () => (flush(), send(socket, endNotice(order.id, { exitCode: 127 }))),
      )
      .finally(() => {
        runs.delete(key);
        changed();
      });
  }

  /** What this computer says it offers: each thing only while its own switch is on, and only what it can do. */
  const offers = (serverId: string): DeviceNotice => ({
    type: "capabilities",
    ownerAccess: ownerAccess(serverId),
    ...(ownerAccess(serverId) && deps.screen && { screen: true }),
    ...(botRuns(serverId) && deps.engine?.available() && { botRuns: true }),
  });

  /** Bot engines running here for a server's bots, by `serverId:runId`. */
  const engines = new Map<string, AbortController>();
  const MAX_ENGINES = 2;
  const enginesOf = (serverId: string) =>
    [...engines.keys()].filter((k) => k.startsWith(`${serverId}:`));
  const stopEngines = (serverId: string) => {
    for (const key of enginesOf(serverId)) engines.get(key)?.abort();
  };
  /**
   * A bot's engine, asked for by the server. It runs only while the person's switch for bot runs is on, at most a couple at a time, and
   * only with arguments this computer vetted itself (`vetEngineArgs`). It stops when the switch goes off or the connection drops.
   */
  function startEngine(
    serverId: string,
    socket: SocketLike,
    order: Extract<DeviceOrder, { type: "engine_start" }>,
  ) {
    const key = `${serverId}:${order.id}`;
    if (engines.has(key)) return;
    const end = (code: number | null, reason?: EngineReason): DeviceNotice => ({
      type: "engine_end",
      id: order.id,
      code,
      ...(reason && { reason }),
    });
    const refuse = (reason: EngineReason) => send(socket, end(null, reason));
    if (!botRuns(serverId) || !up.has(serverId) || !wanted.has(serverId) || paused)
      return refuse("off");
    if (!deps.engine) return refuse("not_installed");
    if (enginesOf(serverId).length >= MAX_ENGINES) return refuse("busy");
    const controller = new AbortController();
    engines.set(key, controller);
    changed();
    // What it prints leaves in pieces that fit a message, a few times a second at most.
    const waiting = { out: "", err: "" };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      for (const type of ["engine_out", "engine_err"] as const) {
        const field = type === "engine_out" ? "out" : "err";
        while (waiting[field]) {
          const data = waiting[field].slice(0, OWNER_LIMITS.chunk);
          waiting[field] = waiting[field].slice(data.length);
          send(socket, { type, id: order.id, data });
        }
      }
    };
    const add = (field: "out" | "err") => (text: string) => {
      waiting[field] += text;
      if (waiting[field].length >= OWNER_LIMITS.chunk) flush();
      else timer ??= setTimeout(flush, 25);
    };
    deps.engine
      .run(
        { serverId, botId: order.botId, args: order.args },
        { signal: controller.signal, onOut: add("out"), onErr: add("err") },
      )
      .then(
        (r) => (flush(), send(socket, end(r.code, r.reason))),
        () => (flush(), send(socket, end(null, "failed"))),
      )
      .finally(() => {
        engines.delete(key);
        changed();
      });
  }

  const reply = (
    socket: SocketLike,
    id: string,
    body: { result: unknown } | { error: { code: string } },
  ) => {
    try {
      socket.send(JSON.stringify({ id, ...body }));
    } catch {}
  };

  async function handle(serverId: string, socket: SocketLike, raw: unknown) {
    let message: { id?: unknown; method?: unknown; params?: unknown };
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (typeof message.id !== "string") return;
    const id = message.id;
    const params = (
      message.params && typeof message.params === "object" ? message.params : {}
    ) as Record<string, unknown>;
    if (paused || !wanted.has(serverId)) return reply(socket, id, { error: { code: "DENIED" } });
    if (message.method === "screenshot") {
      if (!deps.screen) return reply(socket, id, { error: { code: "UNSUPPORTED" } });
      // Like a command from another device: only while the switch is on.
      if (!mirroring(serverId)) return reply(socket, id, { error: { code: "DENIED" } });
      try {
        const jpeg = await deps.screen.capture();
        return reply(socket, id, { result: { jpeg: Buffer.from(jpeg).toString("base64") } });
      } catch {
        return reply(socket, id, { error: { code: "UNAVAILABLE" } });
      }
    }
    if (message.method !== "run" && message.method !== "list")
      return reply(socket, id, { error: { code: "UNSUPPORTED" } });

    const method = message.method;
    const detail = String(method === "run" ? (params.command ?? "") : (params.path ?? "")).slice(
      0,
      2_000,
    );
    if (!detail) return reply(socket, id, { error: { code: "UNSUPPORTED" } });
    const botId = typeof params.botId === "string" ? params.botId : "";
    const guarded = method === "run" ? guardedWords(detail) : [];
    if (!botId || guarded.length || !grants.allows(serverId, botId)) {
      deps.attention?.();
      const decision = await approvals.ask({
        serverId,
        serverName: registry.get(serverId)?.name ?? "A Zetta server",
        bot: String(params.bot ?? "a bot").slice(0, 80),
        method,
        detail,
        guarded,
      });
      if (decision === "deny" || paused || !wanted.has(serverId))
        return reply(socket, id, { error: { code: "DENIED" } });
      if (decision === "always" && botId) grants.allow(serverId, botId);
    }
    reply(socket, id, { result: method === "run" ? await run(detail) : await list(detail) });
  }

  function connect(serverId: string, attempt = 0) {
    const entry = registry.get(serverId);
    const device = tokens.getDevice(serverId);
    if (!entry || !device?.enabled || paused || !wanted.has(serverId) || live.has(serverId)) return;
    const socket = open(toSocketUrl(entry.apiOrigin), device.credential);
    let opened = false;
    const record = {
      socket,
      ping: undefined as ReturnType<typeof setInterval> | undefined,
      tunnel: undefined as TunnelConnection | undefined,
    };
    live.set(serverId, record);
    socket.onopen = () => {
      opened = true;
      up.add(serverId);
      // The server assumes the switch is off until told otherwise, so nothing is sent while it is.
      if (ownerAccess(serverId) || botRuns(serverId)) send(socket, offers(serverId));
      if (ownerAccess(serverId)) showPending(serverId, socket);
      if (deps.tunnels) {
        record.tunnel = deps.tunnels.attach(
          serverId,
          (data) => socket.send(data),
          () => !paused && wanted.has(serverId),
        );
        // Tells the server this computer can carry connections (every one still asks the person).
        socket.send(JSON.stringify({ type: "hello", tunnel: true }));
      }
      record.ping = setInterval(() => {
        try {
          socket.send("ping");
        } catch {}
      }, deps.pingMs ?? 20_000);
      (record.ping as { unref?: () => void }).unref?.();
      changed();
    };
    socket.onmessage = (event) => {
      if (record.tunnel?.message(event.data)) return;
      // An answer to a request this computer showed (from the owner's other device), not a request for it to run something.
      const order = typeof event.data === "string" ? parseOrder(event.data) : null;
      if (order?.type === "decide") return answer(serverId, order);
      if (order?.type === "run_start") return startRun(serverId, socket, order);
      if (order?.type === "run_cancel") return void runs.get(`${serverId}:${order.id}`)?.abort();
      if (order?.type === "engine_start") return startEngine(serverId, socket, order);
      if (order?.type === "engine_cancel")
        return void engines.get(`${serverId}:${order.id}`)?.abort();
      void handle(serverId, socket, event.data);
    };
    socket.onclose = () => {
      if (record.ping) clearInterval(record.ping);
      record.tunnel?.closeAll();
      if (live.get(serverId) === record) {
        live.delete(serverId);
        up.delete(serverId);
        stopRuns(serverId);
        stopEngines(serverId);
      }
      changed();
      if (!wanted.has(serverId) || paused) return;
      // Try again: quickly after a connection that had worked, slower while the server is not answering.
      const wait = opened ? 1_000 : Math.min(2_000 * 2 ** attempt, 60_000);
      void sleep(wait).then(() => connect(serverId, opened ? 0 : attempt + 1));
    };
    socket.onerror = () => {};
  }

  function disconnect(serverId: string) {
    const record = live.get(serverId);
    if (!record) return;
    live.delete(serverId);
    up.delete(serverId);
    stopRuns(serverId);
    stopEngines(serverId);
    if (record.ping) clearInterval(record.ping);
    record.tunnel?.closeAll();
    try {
      record.socket.close();
    } catch {}
  }

  /** Pairs this computer with a server it is signed in to. Returns false when the server did not accept it. */
  async function pair(serverId: string): Promise<boolean> {
    const entry = registry.get(serverId);
    const token = entry ? await deps.accessToken(serverId) : null;
    if (!entry || !token) return false;
    try {
      const res = await fetcher(`${entry.apiOrigin}/api/devices`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: deviceNameFrom(hostnameOf()), platform: platformOf() }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { device?: { id?: unknown }; credential?: unknown };
      if (typeof body.device?.id !== "string" || typeof body.credential !== "string") return false;
      tokens.setDevice(serverId, {
        deviceId: body.device.id,
        credential: body.credential,
        enabled: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  return {
    get paused() {
      return paused;
    },
    state(serverId: string): CompanionState {
      return {
        enabled: Boolean(tokens.getDevice(serverId)?.enabled),
        connected: up.has(serverId) && wanted.has(serverId),
        paused,
        ownerAccess: ownerAccess(serverId),
        botRuns: botRuns(serverId),
      };
    },
    states(): Record<string, CompanionState> {
      return Object.fromEntries(
        registry
          .list()
          .filter((e) => e.kind === "remote")
          .map((e) => [e.id, this.state(e.id)]),
      );
    },
    /** Turns sharing on for a server: pairs if this computer is not yet, then connects. */
    async enable(serverId: string): Promise<boolean> {
      const known = tokens.getDevice(serverId);
      if (known) tokens.setDevice(serverId, { ...known, enabled: true });
      else if (!(await pair(serverId))) return false;
      wanted.add(serverId);
      connect(serverId);
      changed();
      return true;
    },
    /**
     * Lets the person's other devices signed in to this server answer what waits here, or takes that back. Turning it off also takes what
     * was shown off those devices at once. Needs sharing to be on for the server: there is nothing to allow before that.
     */
    setOwnerAccess(serverId: string, on: boolean): boolean {
      const known = tokens.getDevice(serverId);
      if (!known || !known.enabled) return false;
      if (ownerAccess(serverId) === on) return true;
      const record = live.get(serverId);
      const shown = approvals.list().filter((a) => a.serverId === serverId && !a.guarded.length);
      if (!on && record && up.has(serverId))
        for (const item of shown) send(record.socket, { type: "approval_closed", id: item.id });
      tokens.setDevice(serverId, { ...known, ownerAccess: on });
      // Taking the say back also stops what the other devices already started.
      if (!on) stopRuns(serverId);
      if (record && up.has(serverId)) {
        send(record.socket, offers(serverId));
        if (on) showPending(serverId, record.socket);
      }
      changed();
      return true;
    },
    /**
     * Lets the server's bots run their engine (Claude Code) on this computer, or takes that back. Taking it back also stops the engines
     * that are running. Needs sharing to be on for the server.
     */
    setBotRuns(serverId: string, on: boolean): boolean {
      const known = tokens.getDevice(serverId);
      if (!known || !known.enabled) return false;
      if (botRuns(serverId) === on) return true;
      tokens.setDevice(serverId, { ...known, botRuns: on });
      if (!on) stopEngines(serverId);
      const record = live.get(serverId);
      if (record && up.has(serverId)) send(record.socket, offers(serverId));
      changed();
      return true;
    },
    /** Turns sharing off: the connection closes, what waits is refused, and what was allowed is forgotten. */
    disable(serverId: string): void {
      const known = tokens.getDevice(serverId);
      // Taking sharing back also takes the other devices' say back: turning sharing on again starts from off.
      if (known)
        tokens.setDevice(serverId, {
          ...known,
          enabled: false,
          ownerAccess: false,
          botRuns: false,
        });
      wanted.delete(serverId);
      disconnect(serverId);
      grants.revokeServer(serverId);
      deps.sites?.revokeServer(serverId);
      approvals.denyAll();
      changed();
    },
    /** Pause or resume every server at once (the tray item). */
    setPaused(next: boolean): void {
      paused = next;
      if (next) {
        for (const serverId of live.keys()) disconnect(serverId);
        approvals.denyAll();
      } else for (const serverId of wanted) connect(serverId);
      changed();
    },
    /** Opens the connections of every server the person turned sharing on for. */
    start(): void {
      for (const entry of registry.list()) {
        if (
          entry.kind !== "remote" ||
          !tokens.getDevice(entry.id)?.enabled ||
          !tokens.get(entry.id)
        )
          continue;
        wanted.add(entry.id);
        connect(entry.id);
      }
    },
    /** The sign-in to a server ended: its sharing ends with it. */
    forget(serverId: string): void {
      this.disable(serverId);
    },
    stop(): void {
      wanted.clear();
      for (const serverId of live.keys()) disconnect(serverId);
      approvals.denyAll();
    },
  };
}
export type Companion = ReturnType<typeof createCompanion>;

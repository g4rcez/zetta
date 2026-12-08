/**
 * What a paired computer and its server say to each other about the person who owns both, over the connection the computer already keeps
 * open (`/api/devices/connect`). Two things: a request that is waiting for the person at the computer can be answered from another of
 * their devices (a phone signed in to the same server), and that person can run a command on the computer from such a device.
 *
 * The computer decides what to share and what to accept: it tells the server whether the owner's other devices may answer (`capabilities`),
 * mirrors a waiting request only then, and takes an answer only for a request it mirrored, from the server it mirrored it to. The server
 * never learns more than the request the person would have read in the desktop window.
 *
 * Erasable syntax only: the server and the desktop app both import this file. Every parser returns null for anything it does not know,
 * and clips nothing: a field over its limit makes the whole message invalid.
 */

/** What a phone may answer. "Always" stays a decision made at the computer: it changes what runs without asking from then on. */
export const OWNER_DECISIONS = ["once", "deny"] as const;
export type OwnerDecision = (typeof OWNER_DECISIONS)[number];

export const MIRRORED_METHODS = ["run", "list", "connect"] as const;
export type MirroredMethod = (typeof MIRRORED_METHODS)[number];

/**
 * `command` is as long as the detail of a request. A `chunk` is a piece of what a command printed: small enough that a frame of them
 * stays far under the largest message either side reads (`MAX_MESSAGE`), even when every character is escaped.
 */
export const OWNER_LIMITS = {
  id: 64,
  detail: 2_000,
  bot: 80,
  command: 2_000,
  chunk: 4_000,
} as const;
const MAX_MESSAGE = 32_768;

/**
 * A bot's engine run is started with the whole command line (the prompt and the bot's instructions are in it), so that one order may be
 * large; everything a run sends back stays small. A bot run is capped in total at the computer too (`ENGINE_LIMITS.output`).
 */
export const ENGINE_LIMITS = {
  /** Largest `engine_start` message, in characters. */
  message: 2_000_000,
  args: 64,
  arg: 1_000_000,
  /** What a run may print in total before the computer stops it, in characters. */
  output: 16_000_000,
} as const;
/** Why a computer did not run a bot's engine, or how it ended without an exit code. */
export const ENGINE_REASONS = [
  "off",
  "not_installed",
  "refused",
  "busy",
  "failed",
  "cancelled",
  "too_much_output",
] as const;
export type EngineReason = (typeof ENGINE_REASONS)[number];

/** Why a computer did not run a command: the person's switch is off, a guarded command was not confirmed, or it is busy. */
export const RUN_REFUSALS = ["off", "needs_confirm", "busy"] as const;
export type RunRefusal = (typeof RUN_REFUSALS)[number];
const ID = /^[0-9a-zA-Z-]{1,64}$/;

/** A request waiting for the person at the computer, as the server may show it to the person's other devices. */
export type MirroredApproval = {
  id: string;
  method: MirroredMethod;
  /** The command line, the path or the site, in full: the person decides on exactly this. */
  detail: string;
  /** The bot that asked, by name. */
  bot: string;
  /** When the computer will refuse it by itself (ms since the epoch). */
  expiresAt: number;
};

/** Computer → server. */
export type DeviceNotice =
  /**
   * What the person let this computer do for their other devices. `ownerAccess`: answer what waits here and run commands. `screen`: it can
   * show its screen (only said with `ownerAccess`). `botRuns`: it runs the person's bots on request. Absent means off.
   */
  | { type: "capabilities"; ownerAccess: boolean; screen?: boolean; botRuns?: boolean }
  | ({ type: "approval" } & MirroredApproval)
  | { type: "approval_closed"; id: string }
  /** Something a running command printed (stdout and stderr together, in the order it came). */
  | { type: "run_output"; id: string; chunk: string }
  /**
   * A command ended. `exitCode` is null when it was stopped (cancelled or out of time) or never ran; `refused` says why it never ran.
   * `truncated`: what it printed was cut at the computer's limit.
   */
  | {
      type: "run_end";
      id: string;
      exitCode: number | null;
      truncated: boolean;
      refused?: RunRefusal;
    }
  /** What a bot's engine printed on stdout (`engine_out`) or stderr (`engine_err`), in pieces. */
  | { type: "engine_out"; id: string; data: string }
  | { type: "engine_err"; id: string; data: string }
  /** A bot's engine ended. `code` is its exit code; null (with a `reason`) when it was stopped or never started. */
  | { type: "engine_end"; id: string; code: number | null; reason?: EngineReason };

/** Server → computer. */
export type DeviceOrder =
  | { type: "decide"; id: string; decision: OwnerDecision }
  /** Run a command line for the person. `confirmed`: the person said yes to the extra question a guarded command asks. */
  | { type: "run_start"; id: string; command: string; confirmed: boolean }
  | { type: "run_cancel"; id: string }
  /**
   * Run the person's bot engine (Claude Code) with these arguments, in the bot's own folder on this computer. The computer checks the
   * arguments itself and refuses what a bot run never needs.
   */
  | { type: "engine_start"; id: string; botId: string; args: string[] }
  | { type: "engine_cancel"; id: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

function json(raw: unknown, max = MAX_MESSAGE): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.length > max) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function parseNotice(raw: unknown): DeviceNotice | null {
  const m = json(raw);
  if (!m) return null;
  if (m.type === "capabilities") {
    const { ownerAccess, screen, botRuns } = m;
    if (typeof ownerAccess !== "boolean") return null;
    if (screen !== undefined && typeof screen !== "boolean") return null;
    if (botRuns !== undefined && typeof botRuns !== "boolean") return null;
    return {
      type: "capabilities",
      ownerAccess,
      ...(screen !== undefined && { screen }),
      ...(botRuns !== undefined && { botRuns }),
    };
  }
  if (m.type === "approval_closed")
    return isId(m.id) ? { type: "approval_closed", id: m.id } : null;
  if (m.type === "engine_out" || m.type === "engine_err")
    return isId(m.id) && isText(m.data, OWNER_LIMITS.chunk)
      ? { type: m.type, id: m.id, data: m.data }
      : null;
  if (m.type === "engine_end") {
    const { id, code, reason } = m;
    const ok = code === null || (Number.isInteger(code) && Math.abs(code as number) < 2 ** 31);
    if (!isId(id) || !ok) return null;
    if (reason !== undefined && !(ENGINE_REASONS as readonly unknown[]).includes(reason))
      return null;
    return {
      type: "engine_end",
      id,
      code: code as number | null,
      ...(reason !== undefined && { reason: reason as EngineReason }),
    };
  }
  if (m.type === "run_output")
    return isId(m.id) && isText(m.chunk, OWNER_LIMITS.chunk)
      ? { type: "run_output", id: m.id, chunk: m.chunk }
      : null;
  if (m.type === "run_end") {
    const { id, exitCode, truncated, refused } = m;
    const code =
      exitCode === null || (Number.isInteger(exitCode) && Math.abs(exitCode as number) < 2 ** 31);
    if (!isId(id) || !code || typeof truncated !== "boolean") return null;
    if (refused !== undefined && !(RUN_REFUSALS as readonly unknown[]).includes(refused))
      return null;
    return {
      type: "run_end",
      id,
      exitCode: exitCode as number | null,
      truncated,
      ...(refused !== undefined && { refused: refused as RunRefusal }),
    };
  }
  if (m.type === "approval") {
    const { id, method, detail, bot, expiresAt } = m;
    if (
      !isId(id) ||
      !(MIRRORED_METHODS as readonly unknown[]).includes(method) ||
      !isText(detail, OWNER_LIMITS.detail) ||
      !isText(bot, OWNER_LIMITS.bot) ||
      typeof expiresAt !== "number" ||
      !Number.isFinite(expiresAt)
    )
      return null;
    return { type: "approval", id, method: method as MirroredMethod, detail, bot, expiresAt };
  }
  return null;
}

export function parseOrder(raw: unknown): DeviceOrder | null {
  // The only order that may be large; it is looked at first, so every other order keeps the small limit.
  if (typeof raw === "string" && raw.startsWith('{"type":"engine_start"')) {
    const e = json(raw, ENGINE_LIMITS.message);
    if (!e || !isId(e.id) || !isId(e.botId) || !Array.isArray(e.args)) return null;
    const args = e.args as unknown[];
    if (!args.length || args.length > ENGINE_LIMITS.args) return null;
    if (!args.every((a) => typeof a === "string" && a.length <= ENGINE_LIMITS.arg)) return null;
    return { type: "engine_start", id: e.id, botId: e.botId, args: args as string[] };
  }
  const m = json(raw);
  if (!m || !isId(m.id)) return null;
  if (m.type === "engine_cancel") return { type: "engine_cancel", id: m.id };
  if (m.type === "run_cancel") return { type: "run_cancel", id: m.id };
  if (m.type === "run_start")
    return isText(m.command, OWNER_LIMITS.command) && typeof m.confirmed === "boolean"
      ? { type: "run_start", id: m.id, command: m.command, confirmed: m.confirmed }
      : null;
  if (m.type !== "decide") return null;
  return (OWNER_DECISIONS as readonly unknown[]).includes(m.decision)
    ? { type: "decide", id: m.id, decision: m.decision as OwnerDecision }
    : null;
}

export const noticeText = (n: DeviceNotice) => JSON.stringify(n);
export const orderText = (o: DeviceOrder) => JSON.stringify(o);

/**
 * The last log entries of this process, kept in memory for the Server page, so an administrator reads them without a shell on the
 * machine. It is fed by evlog's `drain`, which already sees every request event; only a few plain fields are kept (when, level, the
 * request line, the status, how long, and a short error message). Never a header, a body or a query string.
 */
import type { DrainContext } from "evlog";

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogEntry = {
  /** Increases by one for each entry: the cursor of the page. */
  seq: number;
  at: string;
  level: LogLevel;
  method: string | null;
  path: string | null;
  status: number | null;
  durationMs: number | null;
  message: string | null;
};

const MESSAGE_MAX = 240;
const PATH_MAX = 200;

const text = (value: unknown, max: number) =>
  typeof value === "string" && value ? value.slice(0, max) : null;

function levelOf(raw: unknown, status: number | null): LogLevel {
  if (typeof raw === "string" && (LOG_LEVELS as readonly string[]).includes(raw))
    return raw as LogLevel;
  if (status !== null && status >= 500) return "error";
  if (status !== null && status >= 400) return "warn";
  return "info";
}

/** Milliseconds from what evlog writes: a number, or text such as `12ms` / `1.2s`. */
function durationOf(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return null;
  const hit = /^(\d+(?:\.\d+)?)\s*(ms|s)$/.exec(raw.trim());
  if (!hit) return null;
  return Number(hit[1]) * (hit[2] === "s" ? 1000 : 1);
}

/** The plain fields of one evlog event. */
export function entryOf(ctx: DrainContext, seq: number): LogEntry {
  const event = ctx.event as Record<string, unknown>;
  const status = typeof event.status === "number" ? event.status : null;
  const rawPath = text(event.path, 2000) ?? text(ctx.request?.path, 2000);
  const error = event.error as { message?: unknown } | string | undefined;
  const failure = typeof error === "string" ? error : text(error?.message, MESSAGE_MAX);
  return {
    seq,
    at: text(event.timestamp, 40) ?? new Date().toISOString(),
    level: levelOf(event.level, status),
    method: text(event.method, 12) ?? text(ctx.request?.method, 12),
    // The address without its query string.
    path: rawPath ? rawPath.split("?")[0]!.slice(0, PATH_MAX) : null,
    status,
    durationMs: durationOf(event.duration),
    message: failure ? failure.slice(0, MESSAGE_MAX) : text(event.message, MESSAGE_MAX),
  };
}

export function createLogBuffer(capacity = 2000) {
  const ring: LogEntry[] = [];
  let next = 1;
  return {
    /** The drain to give `createApp`. */
    drain: (ctx: DrainContext) => {
      ring.push(entryOf(ctx, next++));
      if (ring.length > capacity) ring.shift();
    },
    push(entry: Omit<LogEntry, "seq">) {
      ring.push({ ...entry, seq: next++ });
      if (ring.length > capacity) ring.shift();
    },
    /**
     * Newest first. `before` is the cursor: the `seq` of the oldest entry of the previous page. `level` is the lowest level wanted.
     * `q` matches the path, message or method, ignoring case.
     */
    read(options: { level?: LogLevel; q?: string; before?: number; limit: number }) {
      const floor = LOG_LEVELS.indexOf(options.level ?? "debug");
      const needle = options.q?.trim().toLowerCase();
      const found: LogEntry[] = [];
      for (let i = ring.length - 1; i >= 0 && found.length <= options.limit; i--) {
        const e = ring[i]!;
        if (options.before !== undefined && e.seq >= options.before) continue;
        if (LOG_LEVELS.indexOf(e.level) < floor) continue;
        if (
          needle &&
          !`${e.method ?? ""} ${e.path ?? ""} ${e.message ?? ""} ${e.status ?? ""}`
            .toLowerCase()
            .includes(needle)
        )
          continue;
        found.push(e);
      }
      const more = found.length > options.limit;
      const items = found.slice(0, options.limit);
      return { items, nextBefore: more ? items[items.length - 1]!.seq : null };
    },
    size: () => ring.length,
  };
}

export type LogBuffer = ReturnType<typeof createLogBuffer>;

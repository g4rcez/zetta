import {
  CANVAS_CLOSE,
  type CanvasClientMessage,
  type CanvasServerMessage,
} from "@zetta/core/canvas";

/** `denied`: the server said this person may not open the board; it is not retried. */
export type LiveStatus = "connecting" | "open" | "reconnecting" | "closed" | "denied";

/** The part of a WebSocket this uses, so a test can stand in for it. */
export type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
};
export type LiveDeps = {
  socket: (url: string) => SocketLike;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  random: () => number;
};
const OPEN = 1;
export const BACKOFF_MS = { first: 500, max: 10_000 } as const;
/** The wait before the next try: it doubles each time up to a ceiling, with a little jitter so a server restart is not met by every tab at once. */
export const backoff = (attempt: number, random: number) =>
  Math.round(Math.min(BACKOFF_MS.max, BACKOFF_MS.first * 2 ** attempt) * (0.75 + random * 0.5));

const realDeps = (): LiveDeps => ({
  socket: (url) => new WebSocket(url) as unknown as SocketLike,
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  random: Math.random,
});

/**
 * A board's socket: it opens, reopens after a drop (waiting longer each time) and stops for good when the server says the person has no
 * access. What to do with a message, and what to send while it is down, is the caller's: this only carries frames.
 */
export function createCanvasLive(options: {
  url: () => string;
  onMessage: (message: CanvasServerMessage) => void;
  onStatus: (status: LiveStatus) => void;
  deps?: Partial<LiveDeps>;
}) {
  const deps = { ...realDeps(), ...options.deps };
  let socket: SocketLike | undefined;
  let attempt = 0;
  let timer: unknown;
  let stopped = false;
  let status: LiveStatus = "connecting";
  const set = (next: LiveStatus) => {
    if (status === next) return;
    status = next;
    options.onStatus(next);
  };

  function open() {
    if (stopped) return;
    set(attempt === 0 ? "connecting" : "reconnecting");
    const next = deps.socket(options.url());
    socket = next;
    next.onopen = () => {
      if (socket !== next) return;
      attempt = 0;
      set("open");
    };
    next.onmessage = (event) => {
      if (socket !== next || typeof event.data !== "string") return;
      try {
        options.onMessage(JSON.parse(event.data) as CanvasServerMessage);
      } catch {
        /* a frame that is not one of ours is ignored */
      }
    };
    next.onclose = (event) => {
      if (socket !== next) return;
      socket = undefined;
      if (stopped) return;
      if (event.code === CANVAS_CLOSE.noAccess) return set("denied");
      // The server sent the person away to open the board again (their access changed): at once, not after a wait.
      const wait = event.code === CANVAS_CLOSE.reopen ? 50 : backoff(attempt++, deps.random());
      set("reconnecting");
      timer = deps.setTimeout(open, wait);
    };
    next.onerror = () => {
      /* `onclose` follows and does the work */
    };
  }
  open();

  return {
    status: () => status,
    /** Sends a message. `false`: there is no open socket, and nothing was sent. */
    send(message: CanvasClientMessage): boolean {
      if (!socket || socket.readyState !== OPEN) return false;
      socket.send(JSON.stringify(message));
      return true;
    },
    close() {
      stopped = true;
      deps.clearTimeout(timer);
      const last = socket;
      socket = undefined;
      last?.close();
      set("closed");
    },
  };
}
export type CanvasLive = ReturnType<typeof createCanvasLive>;

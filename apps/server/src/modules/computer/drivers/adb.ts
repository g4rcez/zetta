import { ComputerError } from "../service";
import type { CredentialField } from "../../integrations/plugins/registry";
import type { DesktopDriver, VmAction } from "./types";

/**
 * What the Android driver needs of the container that runs the emulator: `adb`, run there. Every command is an argv array; nothing is
 * ever joined into a shell line on this side. (`adb shell` itself hands its arguments to the phone's shell, so each value that comes
 * from a bot goes through `quote` before it is put in one.)
 */
export type AdbPort = {
  /** Runs `adb <args>`; stdout as text. */
  run(
    args: string[],
    o?: { signal?: AbortSignal | undefined; timeout?: number },
  ): Promise<{ code: number; stdout: string }>;
  /** Runs `adb <args>` and returns stdout untouched: a screenshot is a PNG, not text. */
  bytes(
    args: string[],
    o?: { signal?: AbortSignal | undefined; timeout?: number },
  ): Promise<Uint8Array>;
  /** Copies a file of the server into the container. */
  copyIn(hostPath: string, containerPath: string): Promise<void>;
  /** Waits; injected so tests do not. */
  sleep?(ms: number): Promise<void>;
};

const CALL_MS = 30_000;
/** The longest the emulator may take to finish booting. */
export const BOOT_MS = 240_000;
const FALLBACK_SIZE = { width: 1080, height: 2400 };
/** A package name: `com.example.app`. A bot may name one to open; nothing else reaches `monkey`. */
export const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const MAX_TEXT = 2000;

/** Android key codes by the names a bot writes (the ones the desktop drivers accept, and the phone's own). */
const KEYS: Record<string, number> = {
  enter: 66,
  return: 66,
  back: 4,
  home: 3,
  menu: 82,
  tab: 61,
  escape: 111,
  esc: 111,
  backspace: 67,
  delete: 112,
  space: 62,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  search: 84,
  recents: 187,
  appswitch: 187,
};

/** A value for the phone's shell: one single-quoted word, whatever it holds. */
export const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * `input text` types one line of printable ASCII. A space is `%s`; a line break is a separate Enter key. Anything else (accents, emoji)
 * is not something `input` can type, so it is refused rather than typed wrong.
 */
export function textSteps(text: string): string[][] {
  if (text.length > MAX_TEXT) throw new ComputerError("INVALID");
  const steps: string[][] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  lines.forEach((line, i) => {
    if (line) {
      // `%s` is how `input text` writes a space, so a text that holds one cannot say it any other way.
      if (!/^[\x20-\x7e]+$/.test(line) || line.includes("%s")) throw new ComputerError("INVALID");
      steps.push(["input", "text", quote(line.replace(/ /g, "%s"))]);
    }
    if (i < lines.length - 1) steps.push(["input", "keyevent", "66"]);
  });
  return steps;
}

export type UiNode = {
  text: string;
  desc: string;
  id: string;
  cls: string;
  clickable: boolean;
  bounds: { x1: number; y1: number; x2: number; y2: number };
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? _;
    const code = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : _;
  });
const attr = (tag: string, name: string) =>
  decode(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? "");

/** The nodes of a `uiautomator dump`, in screen order, with a frame each. A node with no usable frame is dropped. */
export function parseUiDump(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  for (const m of xml.matchAll(/<node\b([^>]*)>/g)) {
    const tag = m[1]!;
    const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attr(tag, "bounds"));
    if (!b) continue;
    const [x1, y1, x2, y2] = [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])] as const;
    if (x2 <= x1 || y2 <= y1) continue;
    nodes.push({
      text: attr(tag, "text"),
      desc: attr(tag, "content-desc"),
      id: attr(tag, "resource-id"),
      cls: attr(tag, "class"),
      clickable: attr(tag, "clickable") === "true",
      bounds: { x1, y1, x2, y2 },
    });
  }
  return nodes;
}

const labelOf = (n: UiNode) =>
  (n.text || n.desc || n.id.split("/").pop() || "").replace(/\s+/g, " ").trim().slice(0, 120);
const roleOf = (n: UiNode) => {
  const c = n.cls.split(".").pop() ?? "";
  if (/EditText/.test(c)) return "input";
  if (/Button/.test(c)) return "button";
  if (/CheckBox|Switch|Toggle/.test(c)) return "toggle";
  if (/Image/.test(c)) return "image";
  return n.clickable ? "button" : "text";
};

/** The numbered screen a bot reads: elements worth naming (a label, or something that can be tapped), each with a number. */
export function screenText(nodes: UiNode[]): {
  text: string;
  frames: Map<number, UiNode["bounds"]>;
} {
  const frames = new Map<number, UiNode["bounds"]>();
  const lines: string[] = [];
  for (const n of nodes) {
    const label = labelOf(n);
    if (!label && !n.clickable) continue;
    const i = frames.size + 1;
    frames.set(i, n.bounds);
    lines.push(`[${i}] ${roleOf(n)}${label ? ` "${label}"` : ""}`);
  }
  return { text: lines.length ? lines.join("\n") : "(nothing readable is on the screen)", frames };
}

const clampInt = (n: number, max = 20_000) => Math.max(0, Math.min(max, Math.round(n)));
const centre = (b: UiNode["bounds"]) => ({
  x: Math.round((b.x1 + b.x2) / 2),
  y: Math.round((b.y1 + b.y2) / 2),
});

/** The size of the screen from `wm size`: `Physical size: 1080x2400` (an `Override size:` line wins). */
export function parseSize(out: string): { width: number; height: number } | undefined {
  const all = [...out.matchAll(/(Physical|Override) size:\s*(\d+)x(\d+)/g)];
  const pick = all.find((m) => m[1] === "Override") ?? all[0];
  return pick ? { width: Number(pick[2]), height: Number(pick[3]) } : undefined;
}

/**
 * Drives the Android emulator of a computer with `adb`. Nothing here decides who may act or which address is allowed: the service has
 * done that before an action arrives.
 */
export function createAdbDriver(port: AdbPort): DesktopDriver {
  const sleep = port.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let size: { width: number; height: number } | undefined;
  let frames = new Map<number, UiNode["bounds"]>();

  const shell = async (args: string[], o?: { signal?: AbortSignal | undefined }) => {
    const out = await port.run(["shell", ...args], { ...o, timeout: CALL_MS });
    if (out.code !== 0) throw new ComputerError("UNAVAILABLE");
    return out.stdout;
  };
  const screenSize = async () => {
    size ??= parseSize(await shell(["wm", "size"]).catch(() => "")) ?? FALLBACK_SIZE;
    return size;
  };
  const swipe = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    ms: number,
    signal?: AbortSignal,
  ) =>
    shell(
      [
        "input",
        "swipe",
        ...[x1, y1, x2, y2].map((n) => String(clampInt(n))),
        String(Math.max(50, Math.min(5000, Math.round(ms)))),
      ],
      { signal },
    );

  async function readFrames(signal?: AbortSignal) {
    const out = await port.run(["exec-out", "uiautomator", "dump", "/dev/tty"], {
      signal,
      timeout: CALL_MS,
    });
    if (out.code !== 0) throw new ComputerError("UNAVAILABLE");
    const xml = out.stdout.slice(
      out.stdout.indexOf("<?xml") >= 0 ? out.stdout.indexOf("<?xml") : 0,
    );
    return screenText(parseUiDump(xml));
  }

  return {
    async ready() {
      const deadline = Date.now() + BOOT_MS;
      for (;;) {
        const booted = await port
          .run(["shell", "getprop", "sys.boot_completed"], { timeout: 10_000 })
          .catch(() => undefined);
        if (booted?.code === 0 && booted.stdout.trim() === "1") break;
        if (Date.now() > deadline) throw new ComputerError("UNAVAILABLE");
        await sleep(2000);
      }
      // Wake the screen and dismiss the lock, so the first tap has a target.
      await shell(["input", "keyevent", "224"]).catch(() => undefined);
      await shell(["input", "keyevent", "82"]).catch(() => undefined);
    },

    async probe() {
      const out = await port.run(["get-state"], { timeout: 10_000 }).catch(() => undefined);
      return out?.code === 0 && out.stdout.trim() === "device";
    },

    async act(action: VmAction, o) {
      const signal = o?.signal;
      switch (action.type) {
        case "click":
          await shell(["input", "tap", String(clampInt(action.x)), String(clampInt(action.y))], {
            signal,
          });
          return;
        case "long_press":
          await swipe(action.x, action.y, action.x, action.y, 800, signal);
          return;
        case "swipe":
          await swipe(action.x1, action.y1, action.x2, action.y2, action.durationMs ?? 300, signal);
          return;
        case "click_element": {
          const frame = frames.get(action.n);
          if (!frame) throw new ComputerError("NO_ELEMENT");
          const at = centre(frame);
          await shell(["input", "tap", String(at.x), String(at.y)], { signal });
          return;
        }
        case "type":
          for (const step of textSteps(action.text)) await shell(step, { signal });
          return;
        case "key": {
          const code = KEYS[action.key.trim().toLowerCase()];
          if (code === undefined) throw new ComputerError("INVALID");
          await shell(["input", "keyevent", String(code)], { signal });
          return;
        }
        case "back":
          await shell(["input", "keyevent", "4"], { signal });
          return;
        case "home":
          await shell(["input", "keyevent", "3"], { signal });
          return;
        case "scroll": {
          // The finger moves the other way: scrolling down is a swipe up.
          const { width, height } = await screenSize();
          const [cx, cy, dx, dy] = [width / 2, height / 2, width * 0.3, height * 0.25];
          const [x1, y1, x2, y2] =
            action.direction === "down"
              ? [cx, cy + dy, cx, cy - dy]
              : action.direction === "up"
                ? [cx, cy - dy, cx, cy + dy]
                : action.direction === "left"
                  ? [cx + dx, cy, cx - dx, cy]
                  : [cx - dx, cy, cx + dx, cy];
          await swipe(x1, y1, x2, y2, 350, signal);
          return;
        }
        case "launch": {
          if (!PACKAGE_NAME.test(action.app)) throw new ComputerError("INVALID");
          const out = await port.run(
            ["shell", "monkey", "-p", action.app, "-c", "android.intent.category.LAUNCHER", "1"],
            { signal, timeout: CALL_MS },
          );
          if (out.code !== 0 || /No activities found|monkey aborted/i.test(out.stdout))
            throw new ComputerError("NOT_FOUND");
          return;
        }
        case "navigate": {
          // The service has already checked the address; it is quoted all the same, since the phone's shell reads it.
          const out = await port.run(
            ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", quote(action.url)],
            { signal, timeout: CALL_MS },
          );
          if (out.code !== 0 || /Error/i.test(out.stdout)) throw new ComputerError("UNAVAILABLE");
          return;
        }
        case "install": {
          const file = Bun.file(action.path);
          // An APK is a zip: anything else is not one, whatever it is called.
          const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
          if (!(head[0] === 0x50 && head[1] === 0x4b)) throw new ComputerError("INVALID");
          const target = "/tmp/zetta-install.apk";
          await port.copyIn(action.path, target);
          const out = await port.run(["install", "-r", "-t", target], { signal, timeout: 120_000 });
          if (out.code !== 0 || !/Success/.test(out.stdout)) throw new ComputerError("UNAVAILABLE");
          return;
        }
        default:
          throw new ComputerError("UNSUPPORTED");
      }
    },

    async screenshot() {
      const png = await port.bytes(["exec-out", "screencap", "-p"], { timeout: CALL_MS });
      if (png.length < 8) throw new ComputerError("UNAVAILABLE");
      return Buffer.from(png).toString("base64");
    },

    async read(o) {
      const read = await readFrames(o.signal);
      frames = read.frames;
      return { kind: "plain", text: `Phone screen (click_element{n} taps [n]):\n${read.text}` };
    },

    // A phone has no sign-in field to fill from a grant: the person types it themselves, in the viewer.
    async fillCredential(_field: CredentialField) {
      throw new ComputerError("UNSUPPORTED");
    },
  };
}

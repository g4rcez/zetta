import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Runs a program and says how it ended. Tests replace it. */
export type RunProgram = (command: string[]) => Promise<{ code: number }>;

const bunRun: RunProgram = async (command) => {
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  return { code: await child.exited };
};

export type ScreenCapture = {
  /** One picture of the main display, as a JPEG small enough to send (the long edge is cut to `maxEdge`). */
  capture(): Promise<Uint8Array>;
};

/**
 * Takes a picture of this computer's screen for the person's other devices. macOS only today (`screencapture` and `sips` ship with it);
 * `null` elsewhere, and the computer then says it cannot show its screen. The picture is made in a private folder that is removed at once,
 * and two requests close together share one picture, so a phone that polls cannot keep the display busy.
 *
 * The system only gives real window contents once the person allowed this app under Privacy > Screen Recording; before that the picture
 * is the desktop picture and the menu bar. That cannot be told from here, so the launcher says it.
 */
export function createScreenCapture(
  options: {
    platform?: NodeJS.Platform;
    run?: RunProgram;
    maxEdge?: number;
    quality?: number;
    /** Requests closer than this share the last picture. */
    minGapMs?: number;
    now?: () => number;
  } = {},
): ScreenCapture | null {
  const {
    platform = process.platform,
    run = bunRun,
    maxEdge = 1600,
    quality = 55,
    minGapMs = 400,
    now = Date.now,
  } = options;
  if (platform !== "darwin") return null;
  let last: { at: number; jpeg: Uint8Array } | undefined;
  let busy: Promise<Uint8Array> | undefined;

  async function take(): Promise<Uint8Array> {
    const dir = await mkdtemp(join(tmpdir(), "zetta-screen-"));
    try {
      const raw = join(dir, "raw.jpg");
      const small = join(dir, "small.jpg");
      // -x: no sound. -t jpg: smaller than png for a screen full of text and windows.
      if ((await run(["/usr/sbin/screencapture", "-x", "-t", "jpg", raw])).code !== 0)
        throw new Error("could not capture");
      const resized = await run([
        "/usr/bin/sips",
        "-Z",
        String(maxEdge),
        "-s",
        "format",
        "jpeg",
        "-s",
        "formatOptions",
        String(quality),
        raw,
        "--out",
        small,
      ]);
      return new Uint8Array(await readFile(resized.code === 0 ? small : raw));
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return {
    async capture() {
      if (last && now() - last.at < minGapMs) return last.jpeg;
      // One at a time: a second request waits for the first picture instead of starting another.
      busy ??= take()
        .then((jpeg) => ((last = { at: now(), jpeg }), jpeg))
        .finally(() => {
          busy = undefined;
        });
      return busy;
    },
  };
}

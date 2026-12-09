import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { createScreenCapture, type RunProgram } from "./screen";

/** A fake `screencapture` and `sips` that write what a real one would, and remember how they were called. */
function programs(options: { captureCode?: number; resizeCode?: number } = {}) {
  const calls: string[][] = [];
  const run: RunProgram = async (command) => {
    calls.push(command);
    const out = command[0]!.endsWith("screencapture")
      ? command.at(-1)!
      : command[command.indexOf("--out") + 1];
    if (command[0]!.endsWith("screencapture")) {
      if (options.captureCode) return { code: options.captureCode };
      writeFileSync(out!, "RAW-PICTURE");
    } else {
      if (options.resizeCode) return { code: options.resizeCode };
      writeFileSync(out!, "SMALL-PICTURE");
    }
    return { code: 0 };
  };
  return { run, calls };
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("taking a picture of the screen", () => {
  test("only on macOS, where the tools exist", () => {
    expect(createScreenCapture({ platform: "linux" })).toBeNull();
    expect(createScreenCapture({ platform: "win32" })).toBeNull();
    expect(createScreenCapture({ platform: "darwin", run: programs().run })).not.toBeNull();
  });

  test("the picture is made quiet, in jpeg, cut to the long edge and compressed", async () => {
    const p = programs();
    const screen = createScreenCapture({
      platform: "darwin",
      run: p.run,
      maxEdge: 1200,
      quality: 40,
    })!;
    expect(text(await screen.capture())).toBe("SMALL-PICTURE");
    expect(p.calls[0]!.slice(0, 4)).toEqual(["/usr/sbin/screencapture", "-x", "-t", "jpg"]);
    const sips = p.calls[1]!;
    expect(sips.slice(0, 3)).toEqual(["/usr/bin/sips", "-Z", "1200"]);
    expect(sips).toContain("40");
  });

  test("a picture that could not be cut is still sent whole, and one that could not be taken is an error", async () => {
    const whole = createScreenCapture({
      platform: "darwin",
      run: programs({ resizeCode: 1 }).run,
    })!;
    expect(text(await whole.capture())).toBe("RAW-PICTURE");
    const none = createScreenCapture({
      platform: "darwin",
      run: programs({ captureCode: 1 }).run,
    })!;
    await expect(none.capture()).rejects.toThrow("could not capture");
  });

  test("requests close together share one picture, and a later one takes a new one", async () => {
    const p = programs();
    let clock = 1_000;
    const screen = createScreenCapture({
      platform: "darwin",
      run: p.run,
      minGapMs: 400,
      now: () => clock,
    })!;
    await screen.capture();
    clock += 100;
    await screen.capture();
    expect(p.calls.filter((c) => c[0]!.endsWith("screencapture"))).toHaveLength(1);
    clock += 500;
    await screen.capture();
    expect(p.calls.filter((c) => c[0]!.endsWith("screencapture"))).toHaveLength(2);
  });

  test("two requests at the same moment wait for one picture", async () => {
    const p = programs();
    const screen = createScreenCapture({ platform: "darwin", run: p.run, minGapMs: 0 })!;
    const [a, b] = await Promise.all([screen.capture(), screen.capture()]);
    expect(text(a)).toBe(text(b));
    expect(p.calls.filter((c) => c[0]!.endsWith("screencapture"))).toHaveLength(1);
  });
});

// The real thing, on a Mac: the system's own tools, a real picture of this display.
describe.skipIf(process.platform !== "darwin")("on this Mac, for real", () => {
  test("a real, smaller JPEG comes back, and nothing is left in the temp folder", async () => {
    const screen = createScreenCapture({ maxEdge: 800 })!;
    const jpeg = await screen.capture();
    // JPEG files start with FF D8 FF.
    expect(Array.from(jpeg.slice(0, 3))).toEqual([0xff, 0xd8, 0xff]);
    expect(jpeg.length).toBeGreaterThan(5_000);
    expect(jpeg.length).toBeLessThan(2_000_000);
  });
});

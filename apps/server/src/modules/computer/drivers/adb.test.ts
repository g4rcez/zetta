import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ComputerError } from "../service";
import {
  createAdbDriver,
  parseSize,
  parseUiDump,
  quote,
  screenText,
  textSteps,
  type AdbPort,
} from "./adb";

const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example" content-desc="" clickable="false" bounds="[0,0][1080,2400]">
    <node index="0" text="Sign in &amp; go" resource-id="com.example:id/login" class="android.widget.Button" content-desc="" clickable="true" bounds="[100,200][500,300]" />
    <node index="1" text="" resource-id="com.example:id/user" class="android.widget.EditText" content-desc="User name" clickable="true" bounds="[100,400][900,500]" />
    <node index="2" text="Line one&#10;line two" resource-id="" class="android.widget.TextView" content-desc="" clickable="false" bounds="[100,600][900,700]" />
    <node index="3" text="" resource-id="" class="android.view.View" content-desc="" clickable="false" bounds="[0,0][0,0]" />
    <node index="4" text="" resource-id="" class="android.widget.ImageView" content-desc="" clickable="true" bounds="[10,10][110,110]" />
  </node>
</hierarchy>
UI hierchary dumped to: /dev/tty`;

type Call = { args: string[] };
function fake(over: Partial<{ stdout: Record<string, string>; boot: number }> = {}) {
  const calls: Call[] = [];
  const copied: [string, string][] = [];
  const slept: number[] = [];
  let boots = over.boot ?? 0;
  const port: AdbPort = {
    async run(args) {
      calls.push({ args });
      const line = args.join(" ");
      if (line === "shell getprop sys.boot_completed")
        return { code: 0, stdout: boots-- > 0 ? "\n" : "1\n" };
      if (line === "get-state") return { code: 0, stdout: "device\n" };
      if (line === "shell wm size") return { code: 0, stdout: "Physical size: 1000x2000\n" };
      if (line.startsWith("exec-out uiautomator")) return { code: 0, stdout: XML };
      if (line.startsWith("install"))
        return {
          code: 0,
          stdout: over.stdout?.install ?? "Performing Streamed Install\nSuccess\n",
        };
      if (line.startsWith("shell monkey"))
        return { code: 0, stdout: over.stdout?.monkey ?? "Events injected: 1\n" };
      if (line.startsWith("shell am start")) return { code: 0, stdout: "Starting: Intent\n" };
      return { code: 0, stdout: "" };
    },
    async bytes(args) {
      calls.push({ args });
      return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    },
    async copyIn(host, target) {
      copied.push([host, target]);
    },
    async sleep(ms) {
      slept.push(ms);
    },
  };
  return { port, calls, copied, slept, shells: () => calls.map((c) => c.args.join(" ")) };
}

describe("quote and typing", () => {
  test("a value for the phone's shell is one quoted word, whatever it holds", () => {
    expect(quote("plain")).toBe("'plain'");
    expect(quote("it's; reboot")).toBe(`'it'\\''s; reboot'`);
    expect(quote("$(id) `id` && x")).toBe("'$(id) `id` && x'");
  });
  test("text is typed a line at a time, spaces as %s, line breaks as Enter", () => {
    expect(textSteps("hello world")).toEqual([["input", "text", "'hello%sworld'"]]);
    expect(textSteps("a\nb")).toEqual([
      ["input", "text", "'a'"],
      ["input", "keyevent", "66"],
      ["input", "text", "'b'"],
    ]);
    expect(textSteps("a\r\nb")).toHaveLength(3);
    expect(textSteps("x\n")).toEqual([
      ["input", "text", "'x'"],
      ["input", "keyevent", "66"],
    ]);
  });
  test("what input cannot type is refused instead of typed wrong", () => {
    expect(() => textSteps("café")).toThrow(ComputerError);
    expect(() => textSteps("100%s")).toThrow(ComputerError);
    expect(() => textSteps("x".repeat(2001))).toThrow(ComputerError);
    // A percent sign that is not followed by an s is typed as it is.
    expect(textSteps("50% off")).toEqual([["input", "text", "'50%%soff'"]]);
  });
});

describe("the screen", () => {
  test("a dump is parsed into frames and decoded text", () => {
    const nodes = parseUiDump(XML);
    expect(nodes.map((n) => n.text || n.desc)).toEqual([
      "",
      "Sign in & go",
      "User name",
      "Line one\nline two",
      "",
    ]);
    expect(nodes[1]!.bounds).toEqual({ x1: 100, y1: 200, x2: 500, y2: 300 });
    expect(nodes[1]!.clickable).toBe(true);
  });
  test("only what is worth naming is numbered", () => {
    const { text, frames } = screenText(parseUiDump(XML));
    expect(text).toBe(
      '[1] button "Sign in & go"\n[2] input "User name"\n[3] text "Line one line two"\n[4] image',
    );
    expect(frames.size).toBe(4);
  });
  test("an empty or broken dump reads as nothing, never throws", () => {
    expect(parseUiDump("")).toEqual([]);
    expect(parseUiDump("<node bounds='garbage'>")).toEqual([]);
    expect(screenText([]).text).toContain("nothing readable");
  });
  test("the size of the screen: an override wins", () => {
    expect(parseSize("Physical size: 1080x2400")).toEqual({ width: 1080, height: 2400 });
    expect(parseSize("Physical size: 1080x2400\nOverride size: 720x1600")).toEqual({
      width: 720,
      height: 1600,
    });
    expect(parseSize("nope")).toBeUndefined();
  });
});

describe("the driver", () => {
  test("ready waits for the boot to finish, then wakes and unlocks", async () => {
    const f = fake({ boot: 2 });
    await createAdbDriver(f.port).ready();
    expect(f.slept).toEqual([2000, 2000]);
    expect(f.shells().slice(-2)).toEqual(["shell input keyevent 224", "shell input keyevent 82"]);
  });
  test("probe is true for a device and false for anything else", async () => {
    expect(await createAdbDriver(fake().port).probe()).toBe(true);
    const down: AdbPort = { ...fake().port, run: async () => ({ code: 1, stdout: "" }) };
    expect(await createAdbDriver(down).probe()).toBe(false);
  });
  test("taps, keys and the phone's own buttons are argv arrays of numbers and names", async () => {
    const f = fake();
    const d = createAdbDriver(f.port);
    await d.act({ type: "click", x: 10.4, y: 20.6 });
    await d.act({ type: "key", key: "Return" });
    await d.act({ type: "back" });
    await d.act({ type: "home" });
    await d.act({ type: "long_press", x: 5, y: 6 });
    await d.act({ type: "swipe", x1: 1, y1: 2, x2: 3, y2: 4, durationMs: 10 });
    expect(f.shells()).toEqual([
      "shell input tap 10 21",
      "shell input keyevent 66",
      "shell input keyevent 4",
      "shell input keyevent 3",
      "shell input swipe 5 6 5 6 800",
      "shell input swipe 1 2 3 4 50",
    ]);
  });
  test("an unknown key is refused, and nothing is sent", async () => {
    const f = fake();
    await expect(createAdbDriver(f.port).act({ type: "key", key: "rm -rf /" })).rejects.toThrow(
      ComputerError,
    );
    expect(f.calls).toHaveLength(0);
  });
  test("scrolling down is a finger moving up, from the middle of the screen", async () => {
    const f = fake();
    const d = createAdbDriver(f.port);
    await d.act({ type: "scroll", direction: "down" });
    await d.act({ type: "scroll", direction: "right" });
    expect(f.shells()).toEqual([
      "shell wm size",
      "shell input swipe 500 1500 500 500 350",
      "shell input swipe 200 1000 800 1000 350",
    ]);
  });
  test("typing sends one command per line, quoted", async () => {
    const f = fake();
    await createAdbDriver(f.port).act({ type: "type", text: "it's me\nok" });
    expect(f.shells()).toEqual([
      `shell input text 'it'\\''s%sme'`,
      "shell input keyevent 66",
      "shell input text 'ok'",
    ]);
  });
  test("an app is opened by its package name only", async () => {
    const f = fake();
    const d = createAdbDriver(f.port);
    await d.act({ type: "launch", app: "com.android.chrome" });
    expect(f.shells()).toEqual([
      "shell monkey -p com.android.chrome -c android.intent.category.LAUNCHER 1",
    ]);
    for (const bad of ["chrome", "com.x; reboot", "../../x", "com.x com.y", ""])
      await expect(d.act({ type: "launch", app: bad })).rejects.toThrow(ComputerError);
    expect(f.calls).toHaveLength(1);
  });
  test("an app that is not installed is NOT_FOUND", async () => {
    const f = fake({ stdout: { monkey: "** No activities found to run, monkey aborted.\n" } });
    const e = await createAdbDriver(f.port)
      .act({ type: "launch", app: "com.not.here" })
      .catch((x) => x);
    expect((e as ComputerError).code).toBe("NOT_FOUND");
  });
  test("an address is opened as a quoted VIEW intent", async () => {
    const f = fake();
    await createAdbDriver(f.port).act({ type: "navigate", url: "https://example.com/a?b=1&c='2'" });
    expect(f.shells()).toEqual([
      `shell am start -a android.intent.action.VIEW -d 'https://example.com/a?b=1&c='\\''2'\\'''`,
    ]);
  });
  test("an element is tapped at the centre of its frame from the last read", async () => {
    const f = fake();
    const d = createAdbDriver(f.port);
    const e = await d.act({ type: "click_element", n: 1 }).catch((x) => x);
    expect((e as ComputerError).code).toBe("NO_ELEMENT");
    const read = await d.read({});
    expect(read).toEqual({
      kind: "plain",
      text: expect.stringContaining('[1] button "Sign in & go"'),
    });
    await d.act({ type: "click_element", n: 1 });
    await d.act({ type: "click_element", n: 2 });
    expect(f.shells().slice(-2)).toEqual(["shell input tap 300 250", "shell input tap 500 450"]);
    await expect(d.act({ type: "click_element", n: 99 })).rejects.toThrow(ComputerError);
  });
  test("the screenshot is the PNG as base64", async () => {
    const png = await createAdbDriver(fake().port).screenshot();
    expect(Buffer.from(png, "base64").subarray(1, 4).toString()).toBe("PNG");
  });
  test("an app is installed from a file that is a zip, and not from one that is not", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adb-it-"));
    try {
      const apk = join(dir, "a.apk");
      const fake1 = join(dir, "b.apk");
      await writeFile(apk, Buffer.from([0x50, 0x4b, 3, 4, 0, 0]));
      await writeFile(fake1, "#!/bin/sh\nrm -rf /\n");
      const f = fake();
      const d = createAdbDriver(f.port);
      await d.act({ type: "install", path: apk });
      expect(f.copied).toEqual([[apk, "/tmp/zetta-install.apk"]]);
      expect(f.shells()).toEqual(["install -r -t /tmp/zetta-install.apk"]);
      await expect(d.act({ type: "install", path: fake1 })).rejects.toThrow(ComputerError);
      expect(f.copied).toHaveLength(1);
      const failing = fake({ stdout: { install: "Failure [INSTALL_FAILED_OLDER_SDK]\n" } });
      await expect(
        createAdbDriver(failing.port).act({ type: "install", path: apk }),
      ).rejects.toThrow(ComputerError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  test("a sign-in cannot be filled from a grant on a phone", async () => {
    await expect(
      createAdbDriver(fake().port).fillCredential({} as never, async () => "x"),
    ).rejects.toThrow(ComputerError);
  });
  test("an action only a desktop has is unsupported here", async () => {
    await expect(createAdbDriver(fake().port).act({ type: "unknown" } as never)).rejects.toThrow(
      ComputerError,
    );
  });
});

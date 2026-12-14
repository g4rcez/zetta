import { existsSync, mkdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { runShellChecks, type Check, type PageAnswer } from "./shell-checks";

/**
 * End-to-end checks of the phone app's shell on an Android emulator: `bun e2e/android.ts` (from apps/mobile, after `bun run certs` at
 * the root). It builds the debug app, starts it on an emulator and drives the pages through the web view's own debugging port, which
 * only a debug build opens. The emulator image is started read-only, so nothing of it changes.
 *
 * It needs a JDK (`JAVA_HOME`), the Android SDK (`ANDROID_HOME`, default ~/Library/Android/sdk) and one emulator image
 * (`ZETTA_E2E_AVD`, default the first one). A real phone is still needed for the camera, the fingerprint check and push.
 *
 *   ZETTA_E2E_KEEP=1   leave the emulator running afterwards
 */
const root = join(import.meta.dir, "..");
const repo = join(root, "../..");
const shots = join(repo, ".e2e-reports/mobile");
const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const adbBin = join(sdk, "platform-tools/adb");
const emulatorBin = join(sdk, "emulator/emulator");
const BUNDLE = "app.zettabot.mobile";
const SERIAL = "emulator-5584";
const PORT = 5584;
const CDP = 9333;

const cert = join(repo, ".certs/localhost.pem");
const key = join(repo, ".certs/localhost-key.pem");
const rootCa = join(repo, ".certs/rootCA.pem");
for (const file of [cert, key, rootCa])
  if (!existsSync(file))
    throw new Error(`Missing ${file}: run \`bun run certs\` at the repository root.`);
if (!process.env.JAVA_HOME) throw new Error("Set JAVA_HOME to a JDK (21 or newer).");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const adb = (...args: string[]) => $`${adbBin} -s ${SERIAL} ${args}`.nothrow().quiet();

// A debug build trusts the development certificate authority of this repository, so the stand-in servers are "https" to the app.
// The files live in the debug source set, are ignored by git and are removed at the end; a release build never has them.
const debugRes = join(root, "android/app/src/debug");
const writeDebugTrust = () => {
  mkdirSync(join(debugRes, "res/raw"), { recursive: true });
  mkdirSync(join(debugRes, "res/xml"), { recursive: true });
  copyFileSync(rootCa, join(debugRes, "res/raw/zetta_e2e_root.pem"));
  writeFileSync(
    join(debugRes, "res/xml/zetta_e2e_network.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<network-security-config>\n  <base-config>\n    <trust-anchors>\n      <certificates src="system" />\n      <certificates src="@raw/zetta_e2e_root" />\n    </trust-anchors>\n  </base-config>\n</network-security-config>\n`,
  );
  writeFileSync(
    join(debugRes, "AndroidManifest.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n  <application android:networkSecurityConfig="@xml/zetta_e2e_network" />\n</manifest>\n`,
  );
};

async function emulator() {
  const running = (await $`${adbBin} devices`.text()).includes(SERIAL);
  if (!running) {
    const avd =
      process.env.ZETTA_E2E_AVD ??
      (await $`${emulatorBin} -list-avds`.text()).trim().split("\n")[0];
    if (!avd)
      throw new Error("No Android emulator image: create one in Android Studio's Device Manager.");
    Bun.spawn(
      [
        emulatorBin,
        "-avd",
        avd,
        "-port",
        String(PORT),
        "-read-only",
        "-no-window",
        "-no-audio",
        "-no-boot-anim",
        "-no-snapshot-save",
      ],
      { stdout: "ignore", stderr: "ignore", stdin: "ignore" },
    ).unref();
  }
  const end = Date.now() + 240_000;
  while (Date.now() < end) {
    if ((await adb("shell", "getprop", "sys.boot_completed")).stdout.toString().trim() === "1")
      return;
    await sleep(2000);
  }
  throw new Error("The emulator did not start.");
}

/** Finds the app's web view debugging socket and opens a connection to the page it shows. */
async function target(): Promise<{ ws: string; url: string }> {
  const pid = (await adb("shell", "pidof", BUNDLE)).stdout.toString().trim();
  if (!pid) throw new Error("The app is not running.");
  await adb("forward", `tcp:${CDP}`, `localabstract:webview_devtools_remote_${pid}`);
  const pages = (await (await fetch(`http://127.0.0.1:${CDP}/json`)).json()) as {
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const found = pages.find((entry) => entry.type === "page");
  if (!found) throw new Error("The app shows no page.");
  return { ws: found.webSocketDebuggerUrl, url: found.url };
}

async function page<T = unknown>(script: string): Promise<PageAnswer<T>> {
  const { ws } = await target();
  const socket = new WebSocket(ws);
  try {
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error("no debugging connection"));
    });
    const answer = new Promise<PageAnswer<T>>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`The app did not answer: ${script.slice(0, 80)}`)),
        15_000,
      );
      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id !== 1) return;
        clearTimeout(timer);
        const result = message.result?.result?.value as { url: string; value: T } | undefined;
        if (message.result?.exceptionDetails || !result)
          return resolve({
            url: "",
            value: undefined as T,
            error: JSON.stringify(message.result?.exceptionDetails ?? message.error),
          });
        resolve(result);
      };
    });
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: {
          expression: `(async () => ({ url: location.href, value: await (async () => { ${script} })() }))()`,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        },
      }),
    );
    return await answer;
  } finally {
    socket.close();
  }
}

mkdirSync(shots, { recursive: true });
let checks: Check[] = [];
try {
  await $`bun scripts/build.ts`.cwd(root).quiet();
  await $`bunx cap sync android`.cwd(root).quiet();
  writeFileSync(join(root, "android/local.properties"), `sdk.dir=${sdk}\n`);
  writeDebugTrust();
  console.log("building the app...");
  const built = await $`nice -n 10 ./gradlew --no-daemon -q :app:assembleDebug`
    .cwd(join(root, "android"))
    .nothrow()
    .quiet();
  if (built.exitCode !== 0) {
    console.error(built.stderr.toString().slice(-3000));
    throw new Error("The Android build failed.");
  }
  await emulator();
  // The stand-in servers listen on this computer; the emulator reaches them as its own localhost.
  await adb("reverse", "tcp:34431", "tcp:34431");
  await adb("reverse", "tcp:34432", "tcp:34432");
  await adb("uninstall", BUNDLE);
  const installed = await adb(
    "install",
    "-r",
    join(root, "android/app/build/outputs/apk/debug/app-debug.apk"),
  );
  if (installed.exitCode !== 0) throw new Error(`Install failed: ${installed.stderr}`);

  const start = async () => {
    await adb("shell", "am", "start", "-n", `${BUNDLE}/.MainActivity`);
    const end = Date.now() + 30_000;
    while (Date.now() < end) {
      if (
        await target().then(
          () => true,
          () => false,
        )
      )
        return;
      await sleep(500);
    }
    throw new Error("The app did not open its page.");
  };
  checks = await runShellChecks(
    {
      platform: "android",
      launcher: "https://launcher.localhost",
      page,
      launch: async () => {
        await adb("shell", "am", "force-stop", BUNDLE);
        await start();
      },
      foreground: async () => {
        await start();
        await sleep(500);
      },
      shot: (name) =>
        $`${adbBin} -s ${SERIAL} exec-out screencap -p > ${join(shots, `android-${name}.png`)}`
          .nothrow()
          .quiet(),
      // What "Share" from another app does: a SEND intent to the app. A script cannot hand over a file the way an app does (that
      // takes a content provider), so only the text goes.
      share: async (text) => {
        await adb(
          "shell",
          "am",
          "start",
          "-n",
          `${BUNDLE}/.MainActivity`,
          "-a",
          "android.intent.action.SEND",
          "-t",
          "text/plain",
          "--es",
          "android.intent.extra.TEXT",
          text,
        );
        return { file: "left out" as const };
      },
    },
    { cert, key },
  );
} finally {
  if (checks.some((entry) => !entry.ok))
    console.error(
      (await adb("logcat", "-d", "-t", "600")).stdout
        .toString()
        .split("\n")
        .filter((line) => /Zetta|Capacitor/.test(line))
        .slice(-30)
        .join("\n"),
    );
  rmSync(debugRes, { recursive: true, force: true });
  writeFileSync(join(shots, "android-checks.json"), `${JSON.stringify(checks, null, 2)}\n`);
  if (!process.env.ZETTA_E2E_KEEP) await adb("emu", "kill");
}

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length || !checks.length ? 1 : 0);

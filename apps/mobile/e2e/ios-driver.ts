import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import type { Driver, PageAnswer } from "./shell-checks";

/**
 * Builds the development app and starts it on an iOS simulator of its own ("Zetta Mobile E2E"), and gives the way to run a script in
 * the page it shows (the development-only test driver in packages/mobile-shell, `TestDriver.swift`).
 * The simulator trusts the development certificate authority of this repository (`bun run certs`).
 */
const root = join(import.meta.dir, "..");
export const repo = join(root, "../..");
export const shots = join(repo, ".e2e-reports/mobile");
const work = join(process.env.ZETTA_E2E_WORK ?? tmpdir(), "zetta-mobile-e2e");
const derived = join(work, "derived");
const commands = join(work, "commands");
const SIM = "Zetta Mobile E2E";
const BUNDLE = "app.zettabot.mobile";

export const tls = {
  cert: join(repo, ".certs/localhost.pem"),
  key: join(repo, ".certs/localhost-key.pem"),
};
const rootCa = join(repo, ".certs/rootCA.pem");

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startIosApp(): Promise<Driver & { stop(): Promise<void> }> {
  for (const file of [tls.cert, tls.key, rootCa])
    if (!existsSync(file))
      throw new Error(`Missing ${file}: run \`bun run certs\` at the repository root.`);
  rmSync(commands, { recursive: true, force: true });
  mkdirSync(commands, { recursive: true });
  mkdirSync(shots, { recursive: true });

  await $`bun scripts/build.ts`.cwd(root).quiet();
  await $`bunx cap sync ios`.cwd(root).quiet();

  const list = (await $`xcrun simctl list devices -j`.json()) as {
    devices: Record<string, { name: string; udid: string; state: string }[]>;
  };
  const found = Object.values(list.devices)
    .flat()
    .find((device) => device.name === SIM);
  const udid = found?.udid ?? (await $`xcrun simctl create ${SIM} "iPhone 17"`.text()).trim();
  if (found?.state !== "Booted") await $`xcrun simctl boot ${udid}`.nothrow().quiet();
  await $`xcrun simctl bootstatus ${udid} -b`.quiet();
  await $`xcrun simctl keychain ${udid} add-root-cert ${rootCa}`.quiet();

  console.log("building the app...");
  // The web assets are copied into the app when it is built, so the build is never skipped. It is signed "to run locally" (no
  // account): the folder the app shares with its share extension only exists for a signed app.
  const built =
    await $`nice -n 10 xcodebuild -project App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator -destination ${`platform=iOS Simulator,id=${udid}`} -derivedDataPath ${derived} build`
      .cwd(join(root, "ios/App"))
      .nothrow()
      .quiet();
  if (built.exitCode !== 0) {
    console.error(
      built.stdout
        .toString()
        .split("\n")
        .filter((line) => /error:/.test(line))
        .join("\n"),
    );
    throw new Error("The iOS build failed.");
  }
  await $`xcrun simctl uninstall ${udid} ${BUNDLE}`.nothrow().quiet();
  await $`xcrun simctl install ${udid} ${join(derived, "Build/Products/Debug-iphonesimulator/App.app")}`.quiet();

  const open = () =>
    $`xcrun simctl launch ${udid} ${BUNDLE}`
      .env({ ...process.env, SIMCTL_CHILD_ZETTA_E2E_DIR: commands })
      .nothrow()
      .quiet();

  let sequence = 0;
  async function page<T = unknown>(script: string): Promise<PageAnswer<T>> {
    const n = ++sequence;
    const out = join(commands, `out-${n}.json`);
    writeFileSync(join(commands, `cmd-${n}.js.tmp`), script);
    await $`mv ${join(commands, `cmd-${n}.js.tmp`)} ${join(commands, `cmd-${n}.js`)}`;
    const until = Date.now() + 15_000;
    while (Date.now() < until) {
      if (existsSync(out)) return JSON.parse(readFileSync(out, "utf8"));
      await sleep(100);
    }
    throw new Error(`The app did not answer command ${n}: ${script.slice(0, 80)}`);
  }

  const launchFresh = async () => {
    await $`xcrun simctl terminate ${udid} ${BUNDLE}`.nothrow().quiet();
    await open();
  };

  return {
    platform: "ios",
    launcher: "capacitor://launcher.localhost",
    page,
    launch: launchFresh,
    // What the share extension does (apps/mobile/ios/App/ZettaShare): the item goes into the folder it shares with the app, and
    // the app comes to the front.
    share: async (text, file) => {
      const group = (
        await $`xcrun simctl get_app_container ${udid} ${BUNDLE} group.app.zettabot.mobile`.text()
      ).trim();
      const folder = join(group, "share");
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "f0"), file.content);
      writeFileSync(
        join(folder, "item.json"),
        JSON.stringify({
          id: `e2e-${Date.now()}`,
          text,
          files: [{ name: file.name, type: file.type, size: file.content.length, stored: "f0" }],
        }),
      );
      // The person shares from another app and lands back in Zetta. (Opening `zetta://share` from a script would stop at the
      // simulator's "Open in Zetta?" question, which the extension's own call never shows.)
      await $`xcrun simctl launch ${udid} com.apple.Preferences`.nothrow().quiet();
      await sleep(1500);
      await open();
      return { file: "sent" as const };
    },
    scan: async (text) => writeFileSync(join(commands, "scan.txt"), text),
    face: {
      enroll: async () => {
        await $`xcrun simctl spawn ${udid} notifyutil -s com.apple.BiometricKit.enrolled 1`
          .nothrow()
          .quiet();
        await $`xcrun simctl spawn ${udid} notifyutil -p com.apple.BiometricKit.enrolled`
          .nothrow()
          .quiet();
      },
      // The simulator's own sheet cannot be driven by a script, so the development build takes the answer from a file
      // (`TestDriver.answerFace`). What is proven is the app's side: when it asks, what it covers, and what lifts the cover.
      answer: async (as) => writeFileSync(join(commands, "face.txt"), as),
    },
    foreground: async () => {
      await open();
      await sleep(800);
    },
    shot: (name) =>
      $`xcrun simctl io ${udid} screenshot ${join(shots, `ios-${name}.png`)}`.nothrow().quiet(),
    stop: async () => {
      if (!process.env.ZETTA_E2E_KEEP) await $`xcrun simctl shutdown ${udid}`.nothrow().quiet();
    },
  };
}

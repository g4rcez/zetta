// Builds the macOS installer: `bun run build:macos` (from apps/desktop, or from the repository root).
//
//   1. stages the server, the web app and the database runtime into the app (scripts/prepare-resources.ts),
//   2. builds and, when a signing identity is set, signs and notarizes the app (electrobun),
//   3. packs it into a DMG with the Zetta logo as the volume icon, a background and the app and Applications places for dragging,
//   4. signs, notarizes and staples the DMG, and checks the result the way Gatekeeper will.
//
// Options: --unsigned (never sign, for a quick local build), --allow-dirty (build the working tree even when signing),
// --clean (build a clean checkout of HEAD even when not signing).
//
// Signing: ELECTROBUN_DEVELOPER_ID names a `Developer ID Application` identity; without it the only such identity in the keychain is used.
// Notarization: ELECTROBUN_APPLEAPIISSUER, ELECTROBUN_APPLEAPIKEY and ELECTROBUN_APPLEAPIKEYPATH name an App Store Connect API key. They can
// live in ~/.config/zetta/macos-release.env (names only, KEY=VALUE lines; the key file itself stays where Apple's tools keep it).
// A signed build never contains uncommitted work: with changes in the tree it is built from a clean checkout of HEAD.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { dmgSettings } from "../src/release/dmg-settings";
import { DMG_LAYOUT } from "../src/release/dmg-layout";
import { developerIds, expandHome, notaryKey, parseEnvFile } from "../src/release/macos-release";

const desktop = join(import.meta.dir, "..");
const repo = join(desktop, "../..");
const args = new Set(process.argv.slice(2));
const arch = process.arch === "arm64" ? "arm64" : "x64";
const DMGBUILD = "dmgbuild==1.6.5";

const fail = (message: string): never => {
  console.error(`build:macos: ${message}`);
  process.exit(1);
};
const step = (message: string) => console.log(`\n== ${message}`);

type RunOptions = { cwd?: string; env?: Record<string, string | undefined> };
/** Runs a command with its output on screen and stops the build when it fails. */
function run(command: string[], options: RunOptions = {}) {
  const result = Bun.spawnSync(command, {
    cwd: options.cwd ?? desktop,
    env: { ...process.env, ...options.env } as Record<string, string>,
    stdout: "inherit",
    stderr: "inherit",
    stdin: "ignore",
  });
  if (result.exitCode !== 0) fail(`failed (${result.exitCode}): ${command.join(" ")}`);
}
/** Runs a command and returns what it printed; the caller decides what a failure means. */
function capture(command: string[], cwd = desktop) {
  const result = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  return {
    code: result.exitCode,
    out: `${result.stdout.toString()}${result.stderr.toString()}`,
  };
}

if (process.platform !== "darwin") fail("this builds the macOS installer, so it runs on a Mac");

// Names of the signing identity and the notary key, kept outside the repository. Values already in the environment win.
const settingsFile = join(homedir(), ".config/zetta/macos-release.env");
if (existsSync(settingsFile))
  for (const [name, value] of Object.entries(parseEnvFile(readFileSync(settingsFile, "utf8"))))
    if (process.env[name] === undefined) process.env[name] = expandHome(value, homedir());

/** The identity to sign with, or undefined for an unsigned build. */
function chooseIdentity(): string | undefined {
  if (args.has("--unsigned")) return undefined;
  if (process.env.ELECTROBUN_DEVELOPER_ID) return process.env.ELECTROBUN_DEVELOPER_ID;
  const ids = developerIds(capture(["security", "find-identity", "-v", "-p", "codesigning"]).out);
  if (ids.length > 1)
    fail(
      `more than one Developer ID in the keychain; set ELECTROBUN_DEVELOPER_ID to one of:\n  ${ids.join("\n  ")}`,
    );
  return ids[0];
}
const identity = chooseIdentity();
if (identity) process.env.ELECTROBUN_DEVELOPER_ID = identity;
else {
  // The app's own build reads these to decide whether to sign: an unsigned build must not see them.
  for (const name of [
    "ELECTROBUN_DEVELOPER_ID",
    "ELECTROBUN_APPLEAPIISSUER",
    "ELECTROBUN_APPLEAPIKEY",
    "ELECTROBUN_APPLEAPIKEYPATH",
    "ELECTROBUN_APPLEID",
    "ELECTROBUN_APPLEIDPASS",
    "ELECTROBUN_TEAMID",
  ])
    delete process.env[name];
}
const notary = identity ? notaryKey(process.env) : undefined;

/** A signed release is built from a clean checkout of HEAD, so uncommitted work (and local files) can never end up in it. */
function buildInCleanCheckout() {
  const sha = capture(["git", "rev-parse", "HEAD"], repo).out.trim();
  const dir = join(tmpdir(), `zetta-release-${sha.slice(0, 8)}`);
  console.log(`building a clean checkout of ${sha.slice(0, 8)} in ${dir}`);
  capture(["git", "worktree", "remove", "--force", dir], repo);
  rmSync(dir, { recursive: true, force: true });
  run(["git", "worktree", "add", "--detach", dir, sha], { cwd: repo });
  try {
    run(["bun", "install", "--frozen-lockfile"], { cwd: dir });
    const runtime = join(repo, "packages/db/.pg-runtime");
    if (existsSync(runtime)) symlinkSync(runtime, join(dir, "packages/db/.pg-runtime"));
    const forwarded = [...args].filter((a) => a !== "--clean" && a !== "--allow-dirty");
    run(["bun", "scripts/build-macos.ts", "--in-place", ...forwarded], {
      cwd: join(dir, "apps/desktop"),
    });
    cpSync(join(dir, "apps/desktop/artifacts"), join(desktop, "artifacts"), { recursive: true });
  } finally {
    capture(["git", "worktree", "remove", "--force", dir], repo);
    capture(["git", "worktree", "prune"], repo);
  }
}

const dirty = capture(["git", "status", "--porcelain"], repo).out.trim().length > 0;
const needsClean =
  !args.has("--in-place") &&
  (args.has("--clean") || (identity && dirty && !args.has("--allow-dirty")));
if (needsClean) {
  step("clean checkout");
  buildInCleanCheckout();
  step("done");
  console.log(`installer: ${join(desktop, "artifacts", `macos-${arch}-zetta.dmg`)}`);
  process.exit(0);
}

console.log(
  identity
    ? `signing with: ${identity}${notary ? " (and notarizing)" : " (no notary key set: signed, not notarized)"}`
    : "unsigned build (no Developer ID): it opens on this Mac but Gatekeeper refuses it on others",
);

step("stage resources");
run(["bun", "scripts/prepare-resources.ts"]);

step("build the app");
run(["bunx", "electrobun", "build", "--env=stable"]);
const app = join(desktop, `build/stable-macos-${arch}/zetta.app`);
if (!existsSync(app)) fail(`the app was not built: ${app}`);

step("pack the installer");
/** A Python with `venv` and the pinned `dmgbuild` in a folder of its own (made once, then reused). */
function dmgbuild(): string {
  const venv = join(desktop, ".cache/dmgbuild");
  const bin = join(venv, "bin/dmgbuild");
  if (existsSync(bin)) return bin;
  const python = existsSync("/usr/bin/python3") ? "/usr/bin/python3" : "python3";
  console.log(`installing ${DMGBUILD} (once)`);
  run([python, "-m", "venv", venv]);
  run([join(venv, "bin/pip"), "install", "--quiet", DMGBUILD]);
  return bin;
}
const work = mkdtempSync(join(tmpdir(), "zetta-dmg-"));
const out = join(desktop, `artifacts/macos-${arch}-zetta.dmg`);
try {
  // The logo as the volume's icon, from the same icon set the app uses.
  const volumeIcon = join(work, "Zetta.icns");
  run(["iconutil", "-c", "icns", join(desktop, "icon.iconset"), "-o", volumeIcon]);
  const settings = join(work, "settings.py");
  writeFileSync(
    settings,
    dmgSettings({
      appPath: app,
      volumeIcon,
      background: join(desktop, "assets/dmg/background.png"),
    }),
  );
  mkdirSync(join(desktop, "artifacts"), { recursive: true });
  rmSync(out, { force: true });
  run([dmgbuild(), "-s", settings, DMG_LAYOUT.volumeName, out]);
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (identity) {
  step("sign the installer");
  run(["codesign", "--force", "--timestamp", "--sign", identity, out]);
}
if (notary) {
  step("notarize the installer (Apple checks it, usually a few minutes)");
  const submitted = capture([
    "xcrun",
    "notarytool",
    "submit",
    out,
    "--key",
    notary.keyPath,
    "--key-id",
    notary.keyId,
    "--issuer",
    notary.issuer,
    "--wait",
  ]);
  console.log(submitted.out.trim());
  if (!/status:\s*Accepted/i.test(submitted.out)) fail("Apple did not accept the installer");
  run(["xcrun", "stapler", "staple", out]);
}

step("check it the way Gatekeeper will");
const assess = capture([
  "spctl",
  "--assess",
  "--type",
  "open",
  "--context",
  "context:primary-signature",
  "--verbose=2",
  out,
]);
console.log(assess.out.trim());
if (notary) {
  const stapled = capture(["xcrun", "stapler", "validate", out]);
  console.log(stapled.out.trim().split("\n").at(-1));
  if (assess.code !== 0 || !/Notarized Developer ID/.test(assess.out))
    fail("Gatekeeper does not accept the installer as notarized");
}
const size = (Bun.file(out).size / 1024 / 1024).toFixed(0);
console.log(`\ninstaller: ${out} (${size} MB)`);

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { shots, startIosApp, tls } from "./ios-driver";
import { runShellChecks, type Check } from "./shell-checks";

/**
 * End-to-end checks of the phone app's shell on an iOS simulator: `bun e2e/ios.ts` (from apps/mobile, after `bun run certs` at the
 * root). What it proves is in `shell-checks.ts`; a real phone is still needed for the camera, the face check and push.
 *
 *   ZETTA_E2E_KEEP=1   leave the simulator running afterwards
 */
const app = await startIosApp();
let checks: Check[] = [];
try {
  checks = await runShellChecks(app, tls);
} finally {
  writeFileSync(join(shots, "ios-checks.json"), `${JSON.stringify(checks, null, 2)}\n`);
  await app.stop();
}

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length || !checks.length ? 1 : 0);

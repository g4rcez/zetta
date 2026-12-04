import { isInstallableEngine, type EngineSource, type SetupWay } from "@zetta/core/engine-install";

import { dockerConfig, harnessCommands, type NativeHarness } from "../chat/harness";
import {
  enginePlatform,
  installState,
  managedExe,
  manualCommand,
  resolveEngineExe,
} from "./managed";

/** The program a harness runs. */
export const harnessBinary = (harness: NativeHarness) => harnessCommands[harness]("x", null)[0]!;

/** How a missing engine can be put in place on this server, and what its administrator types when Zetta cannot do it. */
export function engineWay(harness: NativeHarness): { way: SetupWay; command: string | null } {
  const image = dockerConfig();
  // Bot runs happen in this image: a program downloaded onto the server would never be used.
  if (image)
    return { way: "image", command: `${image.bin} build -t ${image.image} docker/harness` };
  if (!isInstallableEngine(harness)) return { way: "manual", command: null };
  // A server for many organizations runs no bot on itself, so installing on it would change nothing.
  const hostRuns = process.env.ZETTA_MODE !== "app";
  return {
    way: hostRuns && enginePlatform(harness) ? "button" : "manual",
    command: manualCommand(harness),
  };
}

/** The setup block of one engine that is not installed. */
export function engineSetupOf(harness: NativeHarness) {
  const state = isInstallableEngine(harness)
    ? installState(harness)
    : { phase: "idle" as const, error: null };
  return { ...engineWay(harness), ...state };
}

/** Where the program a bot would run comes from, for an installed engine. */
export function engineSource(
  harness: NativeHarness,
  resolve: (name: string) => string | null = resolveEngineExe,
): EngineSource {
  if (dockerConfig()) return "image";
  const binary = harnessBinary(harness);
  const found = resolve(binary);
  return found && found === managedExe(binary) ? "zetta" : "computer";
}

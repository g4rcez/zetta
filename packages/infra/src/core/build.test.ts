import { describe, expect, test } from "bun:test";

import { BUILD_STEP_TIMEOUT_MS, compileTarget, runCommand } from "./build";
import { UpdateRefused } from "./errors";

test("the program is built for the server's system, not for this computer's", () => {
  expect(compileTarget("x86_64\n")).toBe("bun-linux-x64");
  expect(compileTarget("aarch64")).toBe("bun-linux-arm64");
  expect(() => compileTarget("riscv64")).toThrow("x86_64 or aarch64");
});

describe("a build step that runs too long", () => {
  test("is stopped, and the refusal names the command and says it timed out", async () => {
    const started = Date.now();
    const error = await runCommand(["sleep", "30"], process.cwd(), undefined, 40).catch((e) => e);
    expect(error).toBeInstanceOf(UpdateRefused);
    expect((error as UpdateRefused).code).toBe("BUILD_TIMEOUT");
    expect((error as UpdateRefused).message).toContain("sleep 30");
    expect((error as UpdateRefused).message).toContain("was stopped");
    // It did not wait for the command.
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("a command that ends in time just ends", async () => {
    await runCommand(["true"], process.cwd(), undefined, 5000);
    const error = await runCommand(["false"], process.cwd(), undefined, 5000).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UpdateRefused);
    expect((error as Error).message).toBe("Failed: false");
  });

  test("the limit is 45 minutes", () => {
    expect(BUILD_STEP_TIMEOUT_MS).toBe(45 * 60_000);
  });
});

// A bot's run does not start while what it uses is being restored: the real `runCli`, with a fake engine, waits for the locks to go.
import { afterAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../chat/harness";
import { copiesRoot, takeRestoreLock } from "./gate";

const home = await mkdtemp(join(tmpdir(), "zetta-gate-"));
const before = { home: process.env.ZETTA_HOME, code: process.env.ZETTA_CODE_ROOT };
process.env.ZETTA_HOME = home;
process.env.ZETTA_CODE_ROOT = join(home, "code");
const reset = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};
afterAll(async () => {
  reset("ZETTA_HOME", before.home);
  reset("ZETTA_CODE_ROOT", before.code);
  await rm(home, { recursive: true, force: true });
});

async function engine() {
  await mkdir(home, { recursive: true });
  const fake = join(home, "fake");
  await writeFile(fake, "#!/bin/sh\necho ran\n");
  await chmod(fake, 0o755);
  return (botId: string, code = false) =>
    runCli({
      harness: "pi",
      prompt: "hi",
      model: null,
      userId: "user-g",
      botId,
      ...(code ? { code: { name: "Dev", email: "dev@example.invalid", mode: "fixed" } } : {}),
      resolve: () => fake,
    });
}
const watch = (run: Promise<string>) => {
  const state = { done: false };
  void run.then(() => {
    state.done = true;
  });
  return state;
};

describe.skipIf(process.platform === "win32")("runs wait for a restore", () => {
  test("a restore of a bot's sign-ins holds that bot's runs only", async () => {
    const run = await engine();
    expect(copiesRoot().startsWith(home)).toBe(true);
    const release = await takeRestoreLock(copiesRoot(), "user-g", "bot-g", ["profile"]);
    const held = run("bot-g");
    const state = watch(held);
    await Bun.sleep(1500); // fixed wait on purpose: the run must still be blocked after it
    expect(state.done).toBe(false);
    expect(await run("bot-other", true)).toContain("ran");
    await release();
    expect(await held).toContain("ran");
  }, 15_000);

  test("a restore of the shared files holds the code runs of every bot of the person", async () => {
    const run = await engine();
    const release = await takeRestoreLock(copiesRoot(), "user-g", "bot-g", ["files"]);
    const first = run("bot-g", true);
    const other = run("bot-other", true);
    const states = [watch(first), watch(other)];
    await Bun.sleep(1500); // fixed wait on purpose: the run must still be blocked after it
    expect(states.map((s) => s.done)).toEqual([false, false]);
    // A run that does not use the folder goes on.
    expect(await run("bot-chat")).toContain("ran");
    await release();
    expect(await first).toContain("ran");
    expect(await other).toContain("ran");
  }, 15_000);
});

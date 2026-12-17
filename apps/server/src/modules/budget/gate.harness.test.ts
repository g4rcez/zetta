import { waitFor } from "@zetta/core/wait-for";
import { afterEach, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessError, runCli, setBudgetGate } from "../chat/harness";

afterEach(() => setBudgetGate(undefined));

/** A fake `claude` that writes what it was given to a file and answers with a result that cost $0.30. */
async function fake() {
  const dir = await mkdtemp(join(tmpdir(), "zetta-budget-"));
  const args = join(dir, "args");
  const path = join(dir, "claude");
  await writeFile(
    path,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\ncat <<'JSON'\n{"type":"result","subtype":"success","is_error":false,"result":"done","total_cost_usd":0.3,"usage":{"input_tokens":1,"output_tokens":1}}\nJSON\n`,
  );
  await chmod(path, 0o755);
  return { path, args };
}

// The fake CLI is a shell script, which Windows cannot execute.
test.skipIf(process.platform === "win32")(
  "a bot over its budget runs nothing: the CLI is never started",
  async () => {
    const f = await fake();
    setBudgetGate({
      admit: async () => {
        throw new HarnessError("budget_exceeded");
      },
      record: async () => {},
    });
    await expect(
      runCli({
        harness: "claude-code",
        prompt: "x",
        model: null,
        botId: "bot-1",
        resolve: () => f.path,
      }),
    ).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(await readFile(f.args, "utf8").catch(() => "never started")).toBe("never started");
  },
);

test.skipIf(process.platform === "win32")(
  "what is left of the month is the run's own ceiling, and its cost is counted",
  async () => {
    const f = await fake();
    const recorded: [string, number][] = [];
    setBudgetGate({
      admit: async () => ({ remainingMicroUsd: 2_340_000 }),
      record: async (botId, cost) => void recorded.push([botId, cost]),
    });
    const out = await runCli({
      harness: "claude-code",
      prompt: "x",
      model: null,
      botId: "bot-1",
      resolve: () => f.path,
    });
    expect(out).toBe("done");
    const args = (await readFile(f.args, "utf8")).split("\n");
    expect(
      args.slice(args.indexOf("--max-budget-usd"), args.indexOf("--max-budget-usd") + 2),
    ).toEqual(["--max-budget-usd", "2.34"]);
    // The record is sent on without waiting for it, so wait until it arrives.
    await waitFor(() => recorded.length > 0);
    expect(recorded).toEqual([["bot-1", 300_000]]);
  },
);

test.skipIf(process.platform === "win32")(
  "a bot with no budget has no ceiling added, and a run with no bot is not asked",
  async () => {
    const f = await fake();
    let asked = 0;
    setBudgetGate({
      admit: async () => {
        asked++;
        return { remainingMicroUsd: null };
      },
      record: async () => {},
    });
    await runCli({
      harness: "claude-code",
      prompt: "x",
      model: null,
      botId: "bot-1",
      resolve: () => f.path,
    });
    expect(await readFile(f.args, "utf8")).not.toContain("--max-budget-usd");
    await runCli({ harness: "claude-code", prompt: "x", model: null, resolve: () => f.path });
    expect(asked).toBe(1);
  },
);

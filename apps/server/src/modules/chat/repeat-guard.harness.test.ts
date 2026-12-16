import { expect, test } from "bun:test";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./harness";

async function script(body: string) {
  const dir = await mkdtemp(join(tmpdir(), "zetta-fake-"));
  const path = join(dir, "fake");
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

const pair = (n: number) =>
  [
    `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t${n}","name":"Read","input":{"file_path":"/srv/a/notes.md"}}]}}`,
    `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t${n}","content":"File not found"}]}}`,
  ].join("\n");

// The fake CLI is a shell script, which Windows cannot execute.
test.skipIf(process.platform === "win32")(
  "a run that repeats one step with the same result is ended, and its reply says why",
  async () => {
    // Five identical rounds, then the fake would go on for half a minute: only the guard ends it sooner.
    const fake = await script(
      `cat <<'JSON'\n{"type":"assistant","message":{"content":[{"type":"text","text":"Looking."}]}}\n${[1, 2, 3, 4, 5].map(pair).join("\n")}\nJSON\nsleep 30`,
    );
    const steps: string[] = [];
    const started = Date.now();
    const out = await runCli({
      harness: "claude-code",
      prompt: "x",
      model: null,
      resolve: () => fake,
      onActivity: (l) => steps.push(l),
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(out).toContain("Stopped early");
    expect(out).toContain("Reading notes.md");
    expect(steps).toContain("Repeating the same step");
  },
  20_000,
);

test.skipIf(process.platform === "win32")(
  "a run whose repeated step keeps changing its answer is left alone",
  async () => {
    const rounds = [1, 2, 3, 4, 5, 6]
      .map((n) => pair(n).replace("File not found", `line ${n}`))
      .join("\n");
    const fake = await script(
      `cat <<'JSON'\n${rounds}\n{"type":"result","subtype":"success","is_error":false,"result":"All done."}\nJSON`,
    );
    const out = await runCli({
      harness: "claude-code",
      prompt: "x",
      model: null,
      resolve: () => fake,
    });
    expect(out).toBe("All done.");
  },
  20_000,
);

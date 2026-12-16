import { expect, test } from "bun:test";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./harness";
import { bindRun, newBound, type RunBound } from "./run-pause";

async function script(body: string) {
  const dir = await mkdtemp(join(tmpdir(), "zetta-fake-"));
  const path = join(dir, "fake");
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

/** One step: a tool call and its answer. Every step differs, so the repeat guard stays quiet. */
const step = (n: number) =>
  [
    `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t${n}","name":"Read","input":{"file_path":"/srv/a/file${n}.md"}}]}}`,
    `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t${n}","content":"line ${n}"}]}}`,
  ].join("\n");
const same = (n: number) =>
  step(n).replace(`file${n}.md`, "notes.md").replace(`line ${n}`, "File not found");
const steps = (n: number, make = step) =>
  Array.from({ length: n }, (_, i) => make(i + 1)).join("\n");
const RESULT = (text: string) =>
  `{"type":"result","subtype":"success","is_error":false,"result":${JSON.stringify(text)}}`;

function run(fake: string, bound: RunBound | undefined, extra: Record<string, unknown> = {}) {
  const abort = new AbortController();
  if (bound) bindRun(abort.signal, bound);
  const labels: string[] = [];
  const started = Date.now();
  return runCli({
    harness: "claude-code",
    prompt: "x",
    model: null,
    resolve: () => fake,
    signal: abort.signal,
    onActivity: (l) => labels.push(l),
    ...extra,
  }).then((out) => ({ out, labels, ms: Date.now() - started }));
}
const unix = test.skipIf(process.platform === "win32");

unix(
  "a run nobody watches is ended at the step ceiling, without an error",
  async () => {
    // Ten steps, then the fake would go on for half a minute: only the ceiling ends it sooner.
    const fake = await script(`cat <<'JSON'\n${steps(10)}\nJSON\nsleep 30`);
    const bound = newBound({ mode: "work", maxSteps: 3, maxMs: 0 });
    const { ms } = await run(fake, bound);
    expect(ms).toBeLessThan(10_000);
    expect(bound.paused).toEqual({ reason: "steps" });
    expect(bound.steps).toBe(3);
  },
  20_000,
);

unix(
  "the same run with no bound, or with a person still watching, goes on to its answer",
  async () => {
    const fake = await script(`cat <<'JSON'\n${steps(10)}\n${RESULT("All done.")}\nJSON`);
    expect((await run(fake, undefined)).out).toBe("All done.");
    const watched = newBound({ mode: "work", maxSteps: 3, maxMs: 0, watched: () => true });
    expect((await run(fake, watched)).out).toBe("All done.");
    expect(watched.paused).toBeUndefined();
    expect(watched.steps).toBe(10);
  },
  20_000,
);

unix(
  "a person who stopped watching: the run is paused at the next step past the ceiling",
  async () => {
    const fake = await script(`cat <<'JSON'\n${steps(10)}\nJSON\nsleep 30`);
    let asked = 0;
    // Watched for the first five checks (steps 3 to 7), then gone.
    const bound = newBound({ mode: "work", maxSteps: 3, maxMs: 0, watched: () => ++asked <= 5 });
    await run(fake, bound);
    expect(bound.paused).toEqual({ reason: "steps" });
    expect(bound.steps).toBe(8);
  },
  20_000,
);

unix(
  "a run that can be written to is asked for a report, and its answer is the reply",
  async () => {
    // The fake prints its steps, then answers only once it is told about the step limit on its input.
    const fake = await script(
      `cat <<'JSON'\n${steps(3)}\nJSON\nwhile read -r line; do case "$line" in *"step limit"*) cat <<'JSON'\n${RESULT("Status: results\nFound two broken links.")}\nJSON\nexit 0;; esac; done`,
    );
    const bound = newBound({ mode: "work", maxSteps: 3, maxMs: 0 });
    const { out, labels } = await run(fake, bound, {
      inbox: { take: async () => [], read: () => {} },
    });
    expect(bound.paused).toEqual({ reason: "steps" });
    expect(out).toBe("Status: results\nFound two broken links.");
    expect(labels).toContain("Paused at the step limit, writing a report");
  },
  20_000,
);

unix(
  "a bot asked for its report that goes on calling tools is ended after a few more",
  async () => {
    const fake = await script(`cat <<'JSON'\n${steps(10)}\nJSON\nsleep 30`);
    const bound = newBound({ mode: "work", maxSteps: 3, maxMs: 0 });
    const { ms } = await run(fake, bound, { inbox: { take: async () => [], read: () => {} } });
    expect(ms).toBeLessThan(10_000);
    expect(bound.paused).toEqual({ reason: "steps" });
    // Two more steps were let through; the third call after the request ended the run.
    expect(bound.steps).toBe(5);
  },
  20_000,
);

unix(
  "a bot that repeats itself with nobody watching is paused as stuck, with no note under its reply",
  async () => {
    const fake = await script(`cat <<'JSON'\n${steps(5, same)}\nJSON\nsleep 30`);
    const bound = newBound({ mode: "work", maxSteps: 100, maxMs: 0 });
    const { out } = await run(fake, bound);
    expect(bound.paused).toEqual({ reason: "repeat" });
    expect(bound.repeated).toBe("Reading notes.md");
    expect(out).not.toContain("Stopped early");
  },
  20_000,
);

unix(
  "the spending limit of a run nobody watches is a pause, not a failure",
  async () => {
    const fake = await script(
      `cat <<'JSON'\n${steps(2)}\n{"type":"result","subtype":"error_max_budget_usd","is_error":true,"result":"budget"}\nJSON\nexit 1`,
    );
    const bound = newBound({ mode: "work", maxSteps: 100, maxMs: 0 });
    await run(fake, bound);
    expect(bound.paused).toEqual({ reason: "budget" });
    expect(bound.steps).toBe(2);
    // With no bound the same run fails, as before.
    expect(run(fake, undefined)).rejects.toMatchObject({ code: "failed" });
  },
  20_000,
);

unix(
  "Stop here: the first tool call ends the run, and an answer written without tools stands",
  async () => {
    const calls = await script(`cat <<'JSON'\n${steps(3)}\nJSON\nsleep 30`);
    const bound = newBound({ mode: "final", maxSteps: 100, maxMs: 0 });
    const { out, ms } = await run(calls, bound);
    expect(ms).toBeLessThan(10_000);
    expect(out).toBe("");
    expect(bound.steps).toBe(0);
    expect(bound.paused).toBeUndefined();
    const answers = await script(`cat <<'JSON'\n${RESULT("Here is what I have.")}\nJSON`);
    expect((await run(answers, newBound({ mode: "final", maxSteps: 100, maxMs: 0 }))).out).toBe(
      "Here is what I have.",
    );
  },
  20_000,
);

unix(
  "an engine that shows no steps is paused by time, and keeps what it wrote",
  async () => {
    const fake = await script(`echo "Half of the report."\nsleep 30`);
    const bound = newBound({ mode: "work", maxSteps: 100, maxMs: 400 });
    const { out, ms } = await run(fake, bound, { harness: "pi" });
    expect(ms).toBeLessThan(10_000);
    expect(bound.paused).toEqual({ reason: "time" });
    expect(out).toBe("Half of the report.");
  },
  20_000,
);

import { describe, expect, test } from "bun:test";
import type { Runner, RunResult } from "../playground/types";
import { createServerRunner } from "./server-runner";

const result = (over: Partial<RunResult> = {}): RunResult => ({
  status: "ok",
  exitCode: 0,
  stdout: "",
  stderr: "",
  truncated: false,
  outputs: [],
  runtimeVersion: "test",
  ...over,
});
const named =
  (name: string, calls: unknown[] = []): Runner =>
  async (spec) => {
    calls.push({ name, spec });
    return result({ stdout: `${name}\n`, stderr: "warn\n", exitCode: 7, status: "failed" });
  };
const signal = new AbortController().signal;

describe("where a command on the server runs", () => {
  test("in a container when there is one, never on the host then", async () => {
    const r = createServerRunner({
      runners: { host: named("host"), container: named("container") },
      hostCode: () => true,
    });
    expect(r.where()).toBe("container");
    expect((await r.run("echo x", signal)).output).toBe("container\nwarn\n");
  });

  test("on the host only while the administrator allows it, asked each time", async () => {
    let allowed = false;
    const r = createServerRunner({ runners: { host: named("host") }, hostCode: () => allowed });
    expect(r.where()).toBeNull();
    await expect(r.run("echo x", signal)).rejects.toThrow("no runner");
    allowed = true;
    expect(r.where()).toBe("host");
    allowed = false;
    expect(r.where()).toBeNull();
  });

  test("the command is the script, as written, and the result keeps the exit code and both streams", async () => {
    const calls: {
      spec: { language: string; entry: string; files: { path: string; content: string }[] };
    }[] = [];
    const r = createServerRunner({
      runners: { container: named("container", calls) },
      hostCode: () => false,
    });
    const command = "echo 'a b' \"$HOME\" | tr a-z A-Z\nls";
    const out = await r.run(command, signal);
    expect(calls[0]!.spec).toMatchObject({
      language: "bash",
      entry: "main.sh",
      files: [{ path: "main.sh", content: command }],
    });
    expect(out).toMatchObject({ status: "failed", exitCode: 7, truncated: false });
  });

  test("nothing at all, nowhere to run", () => {
    expect(createServerRunner({ runners: {}, hostCode: () => true }).where()).toBeNull();
  });
});

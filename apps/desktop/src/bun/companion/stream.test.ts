import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamCommand } from "./exec";

/** Real shells, real processes: what a person's own computer does. */
const collect = async (
  command: string,
  options: Partial<Parameters<typeof streamCommand>[1]> = {},
) => {
  let output = "";
  const result = await streamCommand(command, {
    onChunk: (t) => void (output += t),
    cwd: tmpdir(),
    ...options,
  });
  return { ...result, output };
};
const alive = async (needle: string) => {
  const p = Bun.spawn(["pgrep", "-f", needle], { stdout: "pipe", stderr: "ignore" });
  await p.exited;
  return (await new Response(p.stdout).text()).trim().length > 0;
};

describe("streaming a real command", () => {
  test("hands over what it prints, with the exit code", async () => {
    const r = await collect("echo hello; echo world");
    expect(r).toEqual({ exitCode: 0, truncated: false, stopped: null, output: "hello\nworld\n" });
  });

  test("stdout and stderr come together, and a failing command keeps its exit code", async () => {
    const r = await collect("echo out; echo err >&2; exit 3");
    expect(r.exitCode).toBe(3);
    expect(r.output).toContain("out");
    expect(r.output).toContain("err");
  });

  test("output arrives while the command still runs, not only at the end", async () => {
    const times: number[] = [];
    const started = Date.now();
    await streamCommand("echo first; sleep 0.4; echo second", {
      cwd: tmpdir(),
      onChunk: () => void times.push(Date.now() - started),
    });
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(times[0]!).toBeLessThan(300);
    expect(times.at(-1)!).toBeGreaterThanOrEqual(350);
  });

  test("runs in the folder it is given, with the app's own environment kept out", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zetta-stream-"));
    try {
      const r = await collect('pwd; echo "[$ZETTA_SECRET_TEST]"', {
        cwd: dir,
        env: { PATH: process.env.PATH, ZETTA_SECRET_TEST: "leaked" },
      });
      expect(r.output).toContain("[]");
      expect(r.output).not.toContain("leaked");
      expect(r.output.split("\n")[0]).toMatch(/zetta-stream-/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pressing stop ends it at once and leaves nothing running, even what the shell started", async () => {
    const needle = "sleep 31.4159";
    const controller = new AbortController();
    const running = collect(`echo started; ${needle}; echo never`, { signal: controller.signal });
    for (let i = 0; i < 60 && !(await alive(needle)); i++) await Bun.sleep(25);
    expect(await alive(needle)).toBe(true);
    const t0 = Date.now();
    controller.abort();
    const r = await running;
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(r).toMatchObject({ exitCode: null, stopped: "cancelled" });
    expect(r.output).toContain("started");
    expect(r.output).not.toContain("never");
    // The shell's child is gone too: the whole group was stopped.
    for (let i = 0; i < 40 && (await alive(needle)); i++) await Bun.sleep(25);
    expect(await alive(needle)).toBe(false);
  });

  test("a command that runs too long is stopped by itself", async () => {
    const r = await collect("echo up; sleep 31.4162", { timeoutMs: 300 });
    expect(r).toMatchObject({ exitCode: null, stopped: "timeout" });
    expect(r.output).toContain("up");
    for (let i = 0; i < 40 && (await alive("sleep 31.4162")); i++) await Bun.sleep(25);
    expect(await alive("sleep 31.4162")).toBe(false);
  });

  test("what it prints past the limit is cut and said so, and the command is still waited for", async () => {
    const r = await collect("head -c 100000 /dev/zero | tr '\\0' 'x'; echo done >&2", {
      maxBytes: 5_000,
    });
    expect(r.truncated).toBe(true);
    expect(r.output.length).toBe(5_000);
    expect(r.exitCode).toBe(0);
  });

  test("a stop that was already pressed never starts it", async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await collect("echo should-not-print; sleep 1", { signal: controller.signal });
    expect(r.stopped).toBe("cancelled");
    expect(r.exitCode).toBeNull();
  });

  test("a program that cannot start is reported, not thrown", async () => {
    const r = await collect("echo x", {
      spawn: () => {
        throw new Error("no shell");
      },
    });
    expect(r.exitCode).toBe(127);
    expect(r.output).toContain("could not run: no shell");
  });
});

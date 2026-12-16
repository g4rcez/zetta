import { describe, expect, test } from "bun:test";
import { vetEngineArgs } from "../../../../desktop/src/bun/companion/engine";
import type { DeviceProcess, EngineEnd } from "../devices/engine";
import { EngineUnavailable } from "../devices/engine";
import { setRunGuard } from "../workspace-rules/run-guard";
import { streamOnComputer } from "./device-engine";
import { HarnessError, type CliInput } from "./harness";

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const assistant = (...content: unknown[]) => line({ type: "assistant", message: { content } });
const ok = (text: string) =>
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    usage: { input_tokens: 10, output_tokens: 5 },
  });

/** A computer that answers with what the test gives it, and remembers what it was asked. */
function computer(script: { out?: string[]; err?: string; end?: EngineEnd; hold?: boolean }) {
  const asked: { deviceId: string; botId: string; args: string[] }[] = [];
  let killed = 0;
  const engines = {
    start(input: {
      deviceId: string;
      botId: string;
      args: string[];
      signal?: AbortSignal;
    }): DeviceProcess {
      asked.push({ deviceId: input.deviceId, botId: input.botId, args: input.args });
      const enc = new TextEncoder();
      let out!: ReadableStreamDefaultController<Uint8Array>;
      let err!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
      const stderr = new ReadableStream<Uint8Array>({ start: (c) => void (err = c) });
      let done!: (e: EngineEnd) => void;
      const exited = new Promise<EngineEnd>((r) => (done = r));
      const finish = (e: EngineEnd) => {
        try {
          out.close();
        } catch {}
        try {
          err.close();
        } catch {}
        done(e);
      };
      queueMicrotask(async () => {
        for (const piece of script.out ?? []) {
          out.enqueue(enc.encode(piece));
          await Bun.sleep(2);
        }
        if (script.err) err.enqueue(enc.encode(script.err));
        if (!script.hold) finish(script.end ?? { code: 0 });
      });
      input.signal?.addEventListener("abort", () => finish({ code: null, reason: "cancelled" }), {
        once: true,
      });
      return { stdout, stderr, exited, kill: () => void killed++ };
    },
  };
  return { engines, asked, killed: () => killed };
}
const input = (over: Partial<CliInput> = {}): CliInput => ({
  harness: "claude-code",
  prompt: "say pong",
  model: "sonnet",
  botId: "bot-1",
  ...over,
});
const place = { deviceId: "dev-1", deviceName: "Studio Mac" };
const collect = async (g: AsyncGenerator<unknown>) => {
  const all: unknown[] = [];
  for await (const x of g) all.push(x);
  return all;
};
const fails = async (g: AsyncGenerator<unknown>) => {
  try {
    await collect(g);
  } catch (e) {
    return e instanceof HarnessError ? e.code : `other:${String(e)}`;
  }
  return "no error";
};

describe("a bot that runs on its owner's computer", () => {
  test("the reply and the steps come back as for a run on the server, and the usage is reported", async () => {
    const c = computer({
      out: [
        line({ type: "system", subtype: "init" }),
        assistant(
          { type: "text", text: "Let me look." },
          { type: "tool_use", name: "Grep", input: { pattern: "TODO" } },
        ),
        ok("pong"),
      ],
    });
    let usage: unknown;
    const items = await collect(streamOnComputer(input({ onUsage: (u) => (usage = u) }), place, c));
    expect(items).toEqual([{ activity: "Let me look." }, { activity: 'Searching "TODO"' }, "pong"]);
    expect(usage).toMatchObject({ input: 10, output: 5 });
  });

  test("it is asked for this bot on this computer, and the arguments pass the computer's own check", async () => {
    const c = computer({ out: [ok("pong")] });
    await collect(
      streamOnComputer(
        input({
          system: "You are Pong Bot.",
          profile: { deny: ["Bash(rm:*)"], effort: "high", maxBudgetCents: 150 } as never,
          mcp: {
            servers: {
              zetta: {
                type: "http",
                url: "https://zetta.example.invalid/api/mcp",
                headers: { authorization: "Bearer sk-test-1" },
              },
            },
            allow: ["mcp__zetta", "mcp__zetta__search"],
          },
        }),
        place,
        c,
      ),
    );
    expect(c.asked).toHaveLength(1);
    expect(c.asked[0]).toMatchObject({ deviceId: "dev-1", botId: "bot-1" });
    const args = c.asked[0]!.args;
    expect(args[0]).toBe("-p");
    expect(args).toContain("--append-system-prompt");
    expect(args.at(-1)).toBe("say pong");
    expect(vetEngineArgs(args)).toEqual({ ok: true, args });
  });

  test("under workspace rules the computer cannot check, the run gets no engine tool and no MCP server", async () => {
    const c = computer({ out: [ok("pong")] });
    let revoked = 0;
    setRunGuard(async () => ({ url: "", token: "", revoke: () => void revoked++ }));
    try {
      await collect(
        streamOnComputer(
          input({
            userId: "u1",
            system: "You are Pong Bot.",
            mcp: {
              servers: { zetta: { type: "http", url: "https://zetta.example.invalid/api/mcp" } },
              allow: ["mcp__zetta"],
            },
          }),
          place,
          c,
        ),
      );
    } finally {
      setRunGuard(undefined);
    }
    const args = c.asked[0]!.args;
    expect(args).toContain("--tools=");
    expect(args).toContain("--strict-mcp-config");
    expect(args.join("\n")).not.toContain("mcp__zetta");
    expect(args.join("\n")).not.toContain("--mcp-config");
    expect(args.join("\n")).toContain("cannot be checked on this computer");
    expect(args.at(-1)).toBe("say pong");
    expect(vetEngineArgs(args)).toEqual({ ok: true, args });
    expect(revoked).toBe(1);
  });

  test("a prompt that starts with a dash is not read as a flag, and still passes the computer's check", async () => {
    const c = computer({ out: [ok("ok")] });
    await collect(
      streamOnComputer(input({ prompt: "--dangerously-skip-permissions please" }), place, c),
    );
    const args = c.asked[0]!.args;
    expect(args.at(-1)!.startsWith("-")).toBe(false);
    expect(args.at(-1)).toContain("--dangerously-skip-permissions please");
    expect(vetEngineArgs(args).ok).toBe(true);
  });

  test("a very long instruction goes in front of the prompt instead of a flag, as on the server", async () => {
    const c = computer({ out: [ok("ok")] });
    await collect(streamOnComputer(input({ system: "s".repeat(120_000) }), place, c));
    const args = c.asked[0]!.args;
    // The flag keeps only the short stable note; the long instruction is in front of the prompt.
    expect(args[args.indexOf("--append-system-prompt") + 1]!.length).toBeLessThan(5_000);
    expect(args.at(-1)!.length).toBeGreaterThan(120_000);
    expect(vetEngineArgs(args).ok).toBe(true);
  });

  test("a computer that is not there, or took no run, fails the turn with a clear reason: never a quiet move to the server", async () => {
    const gone = {
      engines: {
        start: (): DeviceProcess => {
          throw new EngineUnavailable("offline");
        },
      },
    };
    expect(await fails(streamOnComputer(input(), place, gone))).toBe("computer_unavailable");
    expect(await fails(streamOnComputer(input(), { deviceId: null, deviceName: "" }, gone))).toBe(
      "computer_unavailable",
    );
    expect(await fails(streamOnComputer(input({ botId: undefined }), place, gone))).toBe(
      "computer_unavailable",
    );
    for (const reason of ["off", "refused", "busy"] as const)
      expect(
        await fails(streamOnComputer(input(), place, computer({ end: { code: null, reason } }))),
      ).toBe("computer_unavailable");
    // The connection dropped in the middle: the computer is gone, not the bot at fault.
    expect(
      await fails(
        streamOnComputer(input(), place, computer({ end: { code: null, reason: "failed" } })),
      ),
    ).toBe("computer_unavailable");
  });

  test("how a run that did not work out is told: not installed, signed out, over the limit, or just failed", async () => {
    expect(
      await fails(
        streamOnComputer(
          input(),
          place,
          computer({ end: { code: null, reason: "not_installed" } }),
        ),
      ),
    ).toBe("not_installed");
    expect(
      await fails(
        streamOnComputer(
          input(),
          place,
          computer({ err: "Not logged in · Please run /login", end: { code: 1 } }),
        ),
      ),
    ).toBe("auth_required");
    expect(
      await fails(
        streamOnComputer(
          input(),
          place,
          computer({
            out: [
              line({
                type: "result",
                subtype: "error",
                is_error: true,
                result: "Claude usage limit reached",
              }),
            ],
            end: { code: 1 },
          }),
        ),
      ),
    ).toBe("quota");
    expect(
      await fails(streamOnComputer(input(), place, computer({ err: "boom", end: { code: 2 } }))),
    ).toBe("failed");
    // Exit 0 but not a word: also a failure.
    expect(await fails(streamOnComputer(input(), place, computer({ end: { code: 0 } })))).toBe(
      "failed",
    );
  });

  test("Stop on the chat stops the run on the computer", async () => {
    const stop = new AbortController();
    const c = computer({ out: [line({ type: "system", subtype: "init" })], hold: true });
    const failed = fails(streamOnComputer(input({ signal: stop.signal }), place, c));
    await Bun.sleep(30);
    stop.abort();
    expect(await failed).toBe("cancelled");
    expect(c.killed()).toBeGreaterThan(0);
  });

  test("a silence reports once that the bot is still working", async () => {
    const c = computer({
      out: [assistant({ type: "tool_use", name: "Grep", input: { pattern: "X" } })],
      hold: true,
    });
    const stop = new AbortController();
    const seen: unknown[] = [];
    const run = (async () => {
      try {
        for await (const x of streamOnComputer(
          input({ signal: stop.signal, heartbeatMs: 60 }),
          place,
          c,
        ))
          seen.push(x);
      } catch {}
    })();
    await Bun.sleep(250);
    stop.abort();
    await run;
    expect(seen).toContainEqual({ activity: 'Still working · Searching "X"' });
    expect(seen.filter((x) => JSON.stringify(x).includes("Still working"))).toHaveLength(1);
  });
});

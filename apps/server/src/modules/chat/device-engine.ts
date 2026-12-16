import { createClaudeStream, type CliProgress } from "./claude-stream";
import {
  claudeArgs,
  failureCodeOf,
  HarnessError,
  joinSystem,
  limitOf,
  SYSTEM_FLAG_MAX_BYTES,
  type CliInput,
} from "./harness";
import { runGuard, runStarterOf } from "../workspace-rules/run-guard";
import { EngineUnavailable, type DeviceEngines } from "../devices/engine";
import type { BotPlace } from "../devices/placement";

/** Where a bot runs, and the way to run it there: the server asks for it on every turn, so a change of place applies to the next turn. */
export type BotComputers = {
  placeOf(botId: string): Promise<BotPlace | undefined>;
  engines: Pick<DeviceEngines, "start">;
};

const NO_ENGINE_TOOLS =
  "This workspace has rules that cannot be checked on this computer, so this run has no engine tools. If you need one, say so in one line.";
const OUTPUT_CAP = 65_000;
/** A run that shows nothing for this long reports once that it is still working, as on the server. */
const HEARTBEAT_MS = 40_000;

/**
 * One turn of a bot whose engine (Claude Code) runs on the person's own computer. It takes the same input as a run on the server, builds
 * the same command line, and reads the same event stream back, so the chat shows the same activity and the same answer. What differs:
 * the computer has its own sign-in, its own folder for this bot, and no skills folder, no code directory, no live shell output and no
 * pictures (a bot with those still answers; it just cannot use them there). The computer checks the arguments itself.
 *
 * The workspace rules cannot check the engine's own tools there (the computer accepts no hook): when one could concern them, the run
 * gets no built-in tool and no MCP server at all. What the bot does through Zetta's own blocks is checked as always.
 *
 * A computer that is not connected, did not take the run, or was removed fails the turn with `computer_unavailable`: the bot never
 * moves to the server by itself, because its files and its sign-in are not the same there.
 */
export async function* streamOnComputer(
  input: CliInput,
  place: BotPlace,
  computers: Pick<BotComputers, "engines">,
): AsyncGenerator<string | CliProgress, void> {
  if (!place.deviceId || !input.botId) throw new HarnessError("computer_unavailable");
  const concerned =
    input.botId && input.userId
      ? await runGuard()?.({
          botId: input.botId,
          userId: input.userId,
          startedBy: runStarterOf(input.signal),
          computer: false,
        })
      : undefined;
  concerned?.revoke();
  const system = concerned
    ? [input.system, NO_ENGINE_TOOLS].filter(Boolean).join("\n\n")
    : input.system;
  const systemFlag =
    system && Buffer.byteLength(system) <= SYSTEM_FLAG_MAX_BYTES ? system : undefined;
  const text = systemFlag ? input.prompt : joinSystem(system, input.prompt);
  // The prompt is the last argument: text that starts with "-" would be read as a flag.
  const prompt = text.startsWith("-") ? ` ${text}` : text;
  const args = claudeArgs(
    prompt,
    input.model,
    undefined,
    input.profile,
    undefined,
    undefined,
    false,
    concerned ? undefined : input.mcp,
    systemFlag,
  ).slice(1);
  // Before the prompt, which stays last.
  if (concerned) args.splice(-1, 0, "--tools=", "--strict-mcp-config");
  let proc;
  try {
    proc = computers.engines.start({
      deviceId: place.deviceId,
      botId: input.botId,
      args,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (e) {
    if (e instanceof EngineUnavailable) throw new HarnessError("computer_unavailable");
    throw e;
  }

  const events = createClaudeStream();
  const decoder = new TextDecoder();
  const reader = proc.stdout.getReader();
  let errText = "";
  const errDone = (async () => {
    const r = proc.stderr.getReader();
    const d = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        if (errText.length < 4_000) errText += d.decode(value, { stream: true });
      }
    } catch {
      /* ignore */
    }
  })();

  let total = 0;
  let over = false;
  const items = (list: ReturnType<typeof events.push>) => {
    const out: (string | CliProgress)[] = [];
    for (const item of list) {
      if (typeof item === "string") {
        total += item.length;
        if (total > OUTPUT_CAP) {
          over = true;
          break;
        }
        out.push(item);
      } else if ("activity" in item) out.push({ activity: item.activity });
      // Live input, boundaries and live step output are for runs on the server.
    }
    return out;
  };

  try {
    let lastFeedback = Date.now();
    let beat = false;
    let read: ReturnType<typeof reader.read> | undefined;
    while (!over) {
      read ??= reader.read();
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const silence = beat
        ? new Promise<never>(() => {})
        : new Promise<"quiet">((r) => {
            quiet = setTimeout(
              () => r("quiet"),
              Math.max(0, (input.heartbeatMs ?? HEARTBEAT_MS) - (Date.now() - lastFeedback)),
            );
          });
      const got = await Promise.race([read, proc.exited, silence]).finally(() =>
        clearTimeout(quiet),
      );
      if (got === "quiet") {
        beat = true;
        lastFeedback = Date.now();
        const last = events.state.lastActivity;
        yield { activity: last ? `Still working · ${last}` : "Still working" };
        continue;
      }
      // The run ended (its stdout is closed too, so the next read says done).
      if (!("done" in got)) {
        read = undefined;
        const rest = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (!rest.done) yield* items(events.push(decoder.decode(rest.value, { stream: true })));
        break;
      }
      read = undefined;
      if (got.done) break;
      const out = items(events.push(decoder.decode(got.value, { stream: true })));
      for (const item of out) {
        lastFeedback = Date.now();
        beat = false;
        yield item;
      }
    }
    if (!over) yield* items(events.end());
    if (events.state.usage) input.onUsage?.(events.state.usage);
    if (over) {
      proc.kill();
      return;
    }
    const end = await proc.exited;
    await Promise.race([errDone, Bun.sleep(200)]);
    if (end.reason === "cancelled") throw new HarnessError("cancelled");
    if (end.reason === "not_installed") throw new HarnessError("not_installed");
    if (end.reason === "off" || end.reason === "refused" || end.reason === "busy")
      throw new HarnessError("computer_unavailable");
    if (end.reason === "too_much_output") return;
    if ((end.code !== 0 && total <= OUTPUT_CAP) || total === 0) {
      const why = `${errText}\n${events.state.errorText ?? ""}`;
      const code =
        end.reason === "failed" && end.code === null
          ? "computer_unavailable"
          : failureCodeOf(why, events.state.limit);
      throw new HarnessError(
        code,
        undefined,
        code === "quota" ? limitOf(why, events.state.limit) : undefined,
      );
    }
  } finally {
    proc.kill();
    reader.cancel().catch(() => {});
  }
}

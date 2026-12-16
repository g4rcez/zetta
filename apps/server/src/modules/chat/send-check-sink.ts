/**
 * Where an engine hands over the results of its own tool calls (Read, WebFetch, Bash, an MCP tool), so a later send can be checked
 * against what the bot read (see send-check.ts). The run of a turn carries its abort signal everywhere, so the signal names the turn,
 * as in run-pause.ts. Nothing else lives here: the engine imports this file and none of the check.
 */

/**
 * A tool call of the engine itself and its result, as the stream parser has them. `seen: "none"`: the engine ran a tool and never
 * showed what it returned (an AG-UI agent that sends no result for its own tool), so what it read is not all known.
 */
export type EngineResult = {
  name: string;
  input: unknown;
  content: unknown;
  failed: boolean;
  seen?: "result" | "none";
};
export type EngineSink = (r: EngineResult) => void;

type Bound = { sink: EngineSink; asked: () => void };
const bound = new WeakMap<AbortSignal, Bound>();

/** For the check: results of the runs of this turn go to `sink`; `asked` is called when an engine takes it. */
export const bindEngineSink = (signal: AbortSignal, to: Bound) => void bound.set(signal, to);

/** For the engine: the sink of this turn, if it is followed. Taking it says that this engine reports its tool results. */
export function engineSink(signal: AbortSignal | undefined): EngineSink | undefined {
  const to = signal ? bound.get(signal) : undefined;
  to?.asked();
  return to?.sink;
}

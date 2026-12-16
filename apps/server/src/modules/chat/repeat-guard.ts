/**
 * Notices a bot that is going round in circles inside one run: it makes the same tool call again and gets the same answer again.
 * A call whose answer changed is progress (a poll, a build that moves on) and starts the count over, so only true repeats count.
 *
 * What happens at each point is the caller's (see `streamCli`): the bot is told first, then asked to answer from what it has, and a
 * bot that still calls tools after that is stopped.
 */
export type RepeatVerdict = "ok" | "warn" | "stop" | "kill";

export const REPEAT_LIMITS = {
  /** Same call and same answer this many times in a row: the bot is told it repeats itself. */
  warnAt: 3,
  /** This many times: the bot is told to stop and answer. */
  stopAt: 5,
  /** Tool calls still allowed after that, for a bot that needs one last step to write its answer. */
  grace: 2,
};

/** What the bot reads when it starts to repeat itself. */
export const REPEAT_WARN =
  "[Zetta] You have made the same tool call several times and got the same result each time. Repeating it will not change the result. Finish with what you have, or try a different approach.";
/** What the bot reads when it went on repeating. */
export const REPEAT_STOP =
  "[Zetta] You are still repeating the same tool call with the same result. Stop calling tools now and write your answer from what you already found. Say plainly what you could not finish.";
/** The line added under the reply, so the person knows why the bot stopped. */
export const repeatNote = (tool: string) =>
  `_Stopped early: the bot kept repeating the same step (${tool}) and got the same result each time. Reply to tell it what to try differently, or ask it to carry on._`;

type Seen = { answer: string; times: number };

export function createRepeatGuard(limits = REPEAT_LIMITS) {
  const pending = new Map<string, string>();
  const seen = new Map<string, Seen>();
  let stopped = false;
  let after = 0;
  return {
    /** A tool call started. "kill": the bot was already told to stop and has used up the calls it had left. */
    call(id: string, name: string, input: unknown): RepeatVerdict {
      if (id) pending.set(id, `${name}\n${JSON.stringify(input ?? null)}`);
      if (!stopped) return "ok";
      after += 1;
      return after > limits.grace ? "kill" : "ok";
    },
    /** The answer of a tool call arrived. */
    result(id: string, content: unknown): RepeatVerdict {
      const call = pending.get(id);
      if (call === undefined) return "ok";
      pending.delete(id);
      const answer = String(Bun.hash(JSON.stringify(content ?? null)));
      const was = seen.get(call);
      const times = was && was.answer === answer ? was.times + 1 : 1;
      seen.set(call, { answer, times });
      if (stopped) return "ok";
      if (times === limits.stopAt) {
        stopped = true;
        return "stop";
      }
      return times === limits.warnAt ? "warn" : "ok";
    },
  };
}

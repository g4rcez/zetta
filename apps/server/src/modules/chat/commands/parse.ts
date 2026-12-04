import {
  readCommand,
  splitPipes,
  type CommandBot,
  type CommandDef,
} from "@zetta/core/chat-commands";

import { isReservedBotName, MENTION_TOKEN_SOURCE, mentionKey } from "@zetta/core/mentions";

import { parseScheduleText, parseWhenPrefix } from "../../features/schedule-text";
import { validTimezone } from "../../features/schedule";
import { newPoll, PollError } from "../polls";
import { toolSchemas, type ToolCall } from "../tools";

/** What a typed command does. `call` is exactly a block a bot could write; the others have no block that stays away from the model. */
export type Action =
  | { do: "call"; call: ToolCall }
  | { do: "task"; title: string }
  | { do: "tasks" }
  | { do: "done"; title: string }
  | { do: "agenda" }
  | { do: "routines" }
  | { do: "remember"; text: string }
  | { do: "recall"; query: string }
  | { do: "goal-stop" }
  | { do: "new-bot"; name: string; description: string }
  /** `members`: a bot id (picked with `@`) or the `@Name` word typed. */
  | { do: "new-room"; title: string; members: string[]; goal: string };

export type ParsedCommand = { def: CommandDef; bot?: CommandBot; action: Action };
export type ParseResult =
  | { ok: true; command: ParsedCommand }
  | { ok: false; problem: string; usage?: string };

class Bad extends Error {}
const bad = (problem: string): never => {
  throw new Bad(problem);
};

const need = (text: string, what: string) => text || bad(`Say ${what}.`);
const within = (text: string, max: number, what: string) =>
  text.length > max ? bad(`The ${what} is longer than ${max} characters.`) : text;

/** The call a bot's block would give, checked by the same schema. */
function call(kind: ToolCall["kind"], args: unknown): Action {
  const parsed = toolSchemas[kind].safeParse(args);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return bad(`${issue?.path.join(".") || kind}: ${issue?.message ?? "not accepted"}`);
  }
  return { do: "call", call: { kind, args: parsed.data } as ToolCall };
}

/** The bots named in a text of `@` mentions only (spaces and commas between them). */
function botRefs(text: string): string[] {
  const refs: string[] = [];
  const left = text.replace(new RegExp(MENTION_TOKEN_SOURCE, "gi"), (_, sigil, __, kind, id) => {
    if (sigil !== "@" || kind.toLowerCase() !== "bot") return bad("Only bots can be in a room.");
    refs.push(id.toLowerCase());
    return " ";
  });
  for (const word of left.split(/[\s,]+/).filter(Boolean)) {
    if (!/^@[\p{L}\p{N}_-]{1,40}$/u.test(word))
      return bad("Name each bot with @, as in @Dev @Ops.");
    refs.push(mentionKey(word.slice(1)));
  }
  return [...new Set(refs)];
}

function action(def: CommandDef, rest: string, timezone: string, now: Date): Action {
  const none = (a: Action) => (rest ? bad(`/${def.name} takes nothing after it.`) : a);
  switch (def.name) {
    case "task":
      return { do: "task", title: within(need(rest, "what the task is"), 200, "title") };
    case "delegate":
      return call("task", { action: "add", title: need(rest, "what the task is") });
    case "tasks":
      return none({ do: "tasks" });
    case "done":
      return { do: "done", title: need(rest, "which task is done") };
    case "agenda":
      return none({ do: "agenda" });
    case "routines":
      return none({ do: "routines" });
    case "remind": {
      const when = parseWhenPrefix(need(rest, "when and what"), { timezone, now });
      if (!when.ok) return bad(when.problem);
      const at = when.at.toISOString();
      return call("agenda", {
        action: "add",
        kind: "reminder",
        title: within(when.rest, 200, "reminder"),
        start: at,
        remindAt: at,
        timezone,
      });
    }
    case "routine": {
      const [when, ...prompt] = splitPipes(rest);
      const text = prompt.join(" | ");
      if (!when || !text) return bad("Write when, then |, then what the bot should do.");
      const read = parseScheduleText(when, { timezone, now });
      if (!read.ok) return bad(read.problem);
      return call("my_routine", {
        action: "create",
        title: text.length > 60 ? `${text.slice(0, 59)}…` : text,
        prompt: text,
        when,
        timezone,
      });
    }
    case "memory": {
      const word = /^(add|search)(?:\s+|$)/i.exec(rest)?.[1]?.toLowerCase();
      const text = rest.slice(word?.length ?? 0).trim();
      if (word === "add")
        return { do: "remember", text: within(need(text, "what to remember"), 2000, "note") };
      return { do: "recall", query: within(need(text, "what to look for"), 300, "search") };
    }
    case "poll": {
      const [question, ...options] = splitPipes(rest);
      if (!question) return bad("Write the question, then each option after a |.");
      try {
        newPoll({ question, options });
      } catch (e) {
        if (e instanceof PollError) return bad(e.safe);
        throw e;
      }
      return call("poll", { action: "create", question, options });
    }
    case "goal": {
      if (/^stop$/i.test(rest)) return { do: "goal-stop" };
      const [goal, ...done] = splitPipes(rest);
      const doneWhen = done.join(" | ");
      if (!goal || !doneWhen) return bad("Write the goal, then |, then how to tell it is done.");
      return call("goal", { goal, done_when: doneWhen });
    }
    case "tool": {
      const found = /^([a-z0-9_-]+)\.([a-zA-Z0-9_.-]+)(?:\s+([\s\S]+))?$/.exec(rest);
      if (!found) return bad("Write the plugin and the tool as plugin.tool.");
      let args: unknown = {};
      if (found[3]) {
        try {
          args = JSON.parse(found[3]);
        } catch {
          return bad('The arguments must be JSON, for example {"repo":"acme/app"}.');
        }
      }
      return call("plugin", { plugin: found[1], tool: found[2], args });
    }
    case "newbot": {
      const [first, ...about] = splitPipes(rest);
      const name = within(need(first ?? "", "the bot's name"), 80, "name");
      if (isReservedBotName(name)) return bad(`A bot cannot be called ${name}.`);
      if (name.startsWith("@")) return bad("Write the new bot's name without @.");
      return { do: "new-bot", name, description: within(about.join(" | "), 2048, "description") };
    }
    case "newroom": {
      const [title, who, ...goal] = rest.split("|").map((part) => part.trim());
      if (!title || !who) return bad("Write the room's title, then |, then its bots as @Name.");
      const members = botRefs(who);
      if (!members.length) return bad("Name at least one bot, as in @Dev.");
      return {
        do: "new-room",
        title: within(title, 120, "title"),
        members,
        goal: within(goal.join(" | ").trim(), 1000, "goal"),
      };
    }
    case "stop":
    case "wrap-up":
    case "wait":
      return bad(`/${def.name} works in the chat while the bot is answering.`);
  }
}

/** Reads a typed command; `undefined` when the text is not one. `timezone` is the person's, from their browser. */
export function parseCommand(
  text: string,
  { timezone, now = new Date() }: { timezone: string; now?: Date },
): ParseResult | undefined {
  const read = readCommand(text);
  if (!read) return undefined;
  const usage = `/${read.def.name} ${read.def.usage}`.trim();
  try {
    if (!validTimezone(timezone)) return bad(`"${timezone}" is not a timezone.`);
    return {
      ok: true,
      command: {
        def: read.def,
        ...(read.bot ? { bot: read.bot } : {}),
        action: action(read.def, read.rest, timezone, now),
      },
    };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, problem: e.message, usage };
    throw e;
  }
}

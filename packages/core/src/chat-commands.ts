/**
 * The `/commands` of the chat: actions a person runs themselves, with no model. The web app reads this for its picker and hints, the
 * server for what to run (modules/chat/commands). Only a word listed here is a command; any other `/something` is an ordinary message.
 */
import { MENTION_TOKEN_SOURCE, mentionKey, unescapeMentionLabel } from "./mentions";

export const COMMAND_NAMES = [
  "task",
  "delegate",
  "tasks",
  "done",
  "remind",
  "agenda",
  "routine",
  "routines",
  "memory",
  "poll",
  "goal",
  "tool",
  "newbot",
  "newroom",
  "stop",
  "wrap-up",
  "wait",
] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];
export type CommandPlace = "chat" | "room";

export type CommandDef = {
  name: CommandName;
  /** What follows the name, for the picker and the hint. */
  usage: string;
  example: string;
  help: string;
  places: readonly CommandPlace[];
  /** `client`: the web app does it itself (it acts on the turn that is running). */
  runner: "server" | "client";
  /** `by_design`: the command itself calls no model, but what it sets up will (a routine runs the bot). */
  later: "never" | "by_design";
};

const BOTH: readonly CommandPlace[] = ["chat", "room"];
const CHAT: readonly CommandPlace[] = ["chat"];

const def = (
  name: CommandName,
  usage: string,
  help: string,
  o: Partial<Pick<CommandDef, "places" | "runner" | "later">> = {},
  example = usage ? `/${name} ${usage}` : `/${name}`,
): CommandDef => ({
  name,
  usage,
  example,
  help,
  places: o.places ?? BOTH,
  runner: o.runner ?? "server",
  later: o.later ?? "never",
});

export const CHAT_COMMANDS: readonly CommandDef[] = [
  def("task", "<title>", "Add a task of yours", {}, "/task Review the PR"),
  def(
    "delegate",
    "<title>",
    "Give the bot a task. It is called back until done",
    { later: "by_design" },
    "/delegate Draft the release notes",
  ),
  def("tasks", "", "List open tasks"),
  def("done", "<title>", "Mark a task done", {}, "/done Review the PR"),
  def("remind", "<when> <what>", "Add a reminder", {}, "/remind tomorrow 9am Call Ana"),
  def("agenda", "", "The next 7 days"),
  def(
    "routine",
    "<when> | <prompt>",
    "Create a routine. Each run uses the bot",
    { later: "by_design" },
    "/routine every day 8am | Summarize my mail",
  ),
  def("routines", "", "List this bot's routines"),
  def(
    "memory",
    "add <text> or search <words>",
    "Save or find something in memory",
    {},
    "/memory add Deploys are on Fridays",
  ),
  def("poll", "<question> | <a> | <b>", "Ask a poll", {}, "/poll Lunch? | Pizza | Sushi"),
  def(
    "goal",
    "<goal> | <done when>, or stop",
    "The bot works until the goal is met",
    { places: CHAT, later: "by_design" },
    "/goal Clear my inbox | no unread mail",
  ),
  def(
    "tool",
    "<plugin>.<tool> {json}",
    "Call a plugin tool of this bot",
    {},
    '/tool github.list_issues {"repo":"acme/app"}',
  ),
  def(
    "newbot",
    "<name> | <what it does>",
    "Create a bot",
    {},
    "/newbot Scout | Researches competitors",
  ),
  def(
    "newroom",
    "<title> | @bot @bot | <goal>",
    "Open a room with bots. Nobody starts until you post",
    {},
    "/newroom Launch | @Dev @Ops | Ship version 2",
  ),
  def("stop", "", "Stop the bot now", { places: CHAT, runner: "client" }),
  def("wrap-up", "", "Stop and ask what it has so far", { places: CHAT, runner: "client" }),
  def("wait", "", "Keep waiting", { places: CHAT, runner: "client" }),
];

const BY_NAME = new Map(CHAT_COMMANDS.map((c) => [c.name as string, c]));

/** The bot a command names right after its word: a mention token (by id) or a plain `@Name`. */
export type CommandBot = { id?: string; key: string };
export type ReadCommand = { def: CommandDef; bot?: CommandBot; rest: string };

const WORD = /^\/([a-z][a-z-]*)(?=\s|$)/i;
const LEADING_TOKEN = new RegExp(`^(?:${MENTION_TOKEN_SOURCE})`, "i");
const LEADING_NAME = /^@([\p{L}\p{N}_-]{1,40})(?=\s|$)/u;

function readBot(text: string): { bot?: CommandBot; rest: string } {
  const token = LEADING_TOKEN.exec(text);
  if (token && token[1] === "@" && token[3]!.toLowerCase() === "bot")
    return {
      bot: { id: token[4]!.toLowerCase(), key: mentionKey(unescapeMentionLabel(token[2]!)) },
      rest: text.slice(token[0].length).trim(),
    };
  const name = LEADING_NAME.exec(text);
  if (name) return { bot: { key: mentionKey(name[1]!) }, rest: text.slice(name[0].length).trim() };
  return { rest: text };
}

/** The command a message is, or undefined when it is an ordinary message. */
export function readCommand(text: string): ReadCommand | undefined {
  const t = text.trim();
  const word = WORD.exec(t);
  const found = word ? BY_NAME.get(word[1]!.toLowerCase()) : undefined;
  if (!found) return undefined;
  const { bot, rest } = readBot(t.slice(word![0].length).trim());
  // The web's own commands are the whole message: "/stop the server" is something said to the bot.
  if (found.runner === "client" && (rest || bot)) return undefined;
  return { def: found, ...(bot ? { bot } : {}), rest };
}

/** `a | b | c` as its parts, empty ones dropped. */
export const splitPipes = (s: string) =>
  s
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * `/commands` a person types: their message and the bot's reply are saved like any other, and **no model runs**. Only the two session
 * routes reach this (a chat's and a room's), so a bot, an outside message, an MCP client or a routine can never run a card-free action
 * by writing a line that looks like a command. Typing it is the approval.
 */
import { mentionKey } from "@zetta/core/mentions";
import { topics } from "@zetta/core/live-topics";
import type { Database } from "@zetta/db";
import { and, eq, type SQL } from "@zetta/db/query";
import { bot, conversation, message } from "@zetta/db/schema/chat";
import { discussion, discussionMember } from "@zetta/db/schema/discussions";
import { z } from "zod";

import { events } from "../../events/bus";
import { AccessError, requireOwned, type ActiveActor } from "../../identity/access";
import { assertAgentsRunning } from "../../preferences/agents-state";
import { insertMessage } from "../messages";
import { sharedVerdict } from "../shared-bot-policy";
import { parseCommand, type ParsedCommand } from "./parse";
import { runAction, type Outcome, type RunContext } from "./run";

export class CommandError extends Error {
  constructor(
    readonly code: "COMMAND_INVALID" | "COMMAND_NOT_ALLOWED",
    readonly safe: string,
    readonly usage?: string,
  ) {
    super(code);
  }
  /** What the person reads under the text box. */
  get text() {
    return this.usage ? `${this.safe} Usage: ${this.usage}` : this.safe;
  }
}

/** The body of the two command routes. */
export const commandBody = z.strictObject({
  text: z.string().trim().min(2).max(4000),
  /** Makes a repeated send harmless: the same id never runs twice. */
  clientRequestId: z.string().min(8).max(100),
  /** The person's IANA timezone, for reminders and routines. */
  timezone: z.string().min(1).max(64),
  parentMessageId: z.string().uuid().optional(),
});
export type CommandInput = z.infer<typeof commandBody>;
export type CommandWhere = { conversationId: string } | { discussionId: string };

type Bot = typeof bot.$inferSelect;
type Message = typeof message.$inferSelect;
type Place = { conversationId: string; discussionId?: string; who: Bot };

export type CommandDeps = {
  db: Database;
  visibleBot(actor: ActiveActor): SQL | undefined;
  /** The services a command acts on, for one bot in one place. */
  context(actor: ActiveActor, place: Place, typed: string): Omit<RunContext, "timezone">;
};

const invalid = (safe: string, usage?: string) => new CommandError("COMMAND_INVALID", safe, usage);
const refused = (safe: string) => new CommandError("COMMAND_NOT_ALLOWED", safe);
const sqlstate = (e: unknown): string | undefined => {
  for (let x = e as { code?: unknown; cause?: unknown } | undefined; x; x = x.cause as typeof x)
    if (typeof x.code === "string") return x.code;
  return undefined;
};

export function createCommands(deps: CommandDeps) {
  const { db } = deps;

  async function visible(actor: ActiveActor, botId: string) {
    const [row] = await db
      .select()
      .from(bot)
      .where(and(eq(bot.id, botId), deps.visibleBot(actor), eq(bot.archived, false)));
    if (!row) throw new AccessError("NOT_FOUND");
    return row;
  }

  /** The conversation the command writes in, and the bot that answers it. */
  async function placeOf(
    actor: ActiveActor,
    where: CommandWhere,
    command: () => ParsedCommand,
  ): Promise<Place> {
    if ("conversationId" in where) {
      const [row] = await db
        .select()
        .from(conversation)
        .where(
          and(
            eq(conversation.id, where.conversationId),
            eq(conversation.ownerUserId, actor.userId),
          ),
        );
      const conv = requireOwned(actor, row);
      if (conv.kind !== "chat") throw refused("Commands run in a chat with a bot, or in a room.");
      const who = await visible(actor, conv.botId);
      const named = command().bot;
      if (named && named.id !== who.id && named.key !== mentionKey(who.name))
        throw invalid(`Commands in this chat run as ${who.name}.`);
      return { conversationId: conv.id, who };
    }
    const [row] = await db
      .select()
      .from(discussion)
      .where(and(eq(discussion.id, where.discussionId), eq(discussion.ownerUserId, actor.userId)));
    const room = requireOwned(actor, row);
    // A room that paused or stalled still takes what the person writes; a closed one takes nothing.
    if (room.status === "resolved" || room.status === "cancelled")
      throw refused(`That room is ${room.status}.`);
    const parsed = command();
    if (!parsed.def.places.includes("room"))
      throw refused(`/${parsed.def.name} works in a chat with one bot, not in a room.`);
    if (!parsed.bot)
      throw invalid(
        "Name the bot that runs it, right after the command.",
        `/${parsed.def.name} @Bot ${parsed.def.usage}`.trim(),
      );
    const members = await db
      .select({ bot })
      .from(discussionMember)
      .innerJoin(bot, eq(bot.id, discussionMember.botId))
      .where(and(eq(discussionMember.discussionId, room.id), eq(bot.archived, false)));
    const hit = members
      .map((m) => m.bot)
      .find((b) => b.id === parsed.bot!.id || mentionKey(b.name) === parsed.bot!.key);
    if (!hit) throw invalid("That bot is not in this room.");
    return {
      conversationId: room.conversationId,
      discussionId: room.id,
      who: await visible(actor, hit.id),
    };
  }

  /** The bots a new room names, by id: a name that is nobody's (or a bot not set up) is said before anything is written. */
  async function roomMembers(actor: ActiveActor, refs: string[]) {
    const bots = await db
      .select()
      .from(bot)
      .where(and(deps.visibleBot(actor), eq(bot.archived, false)));
    // The person's own bot wins over another of the same name.
    bots.sort(
      (a, b) => Number(b.ownerUserId === actor.userId) - Number(a.ownerUserId === actor.userId),
    );
    return refs.map((ref) => {
      const hit = bots.find((b) => b.id === ref) ?? bots.find((b) => mentionKey(b.name) === ref);
      if (!hit) throw invalid(`There is no bot called "${ref.slice(0, 60)}" that you can use.`);
      if (!hit.onboarded) throw refused(`${hit.name} is not ready yet; finish its setup first.`);
      return hit.id;
    });
  }

  /** A second bot of the same name could not be told apart by `@`. */
  async function nameIsFree(actor: ActiveActor, name: string) {
    const mine = await db
      .select({ name: bot.name })
      .from(bot)
      .where(and(eq(bot.ownerUserId, actor.userId), eq(bot.archived, false)));
    const taken = mine.find((b) => mentionKey(b.name) === mentionKey(name));
    if (taken) throw invalid(`You already have a bot called ${taken.name}.`);
  }

  /** What this command may not do, said before anything is written. */
  async function gate(actor: ActiveActor, who: Bot, command: ParsedCommand) {
    const own = who.ownerUserId === actor.userId;
    if (!own && !who.onboarded) throw refused(`${who.name} is not ready yet.`);
    const { action } = command;
    if (action.do === "new-bot") await nameIsFree(actor, action.name);
    if (action.do === "new-room") action.members = await roomMembers(actor, action.members);
    if (action.do !== "call") return;
    const { kind, args } = action.call;
    // These start or reach a bot's work, so "pause all" and setup count; the rest only write the person's own things.
    if (kind === "goal" || kind === "task" || kind === "plugin")
      await assertAgentsRunning(db, actor.userId);
    if ((kind === "task" || kind === "plugin") && !who.onboarded)
      throw refused(`Finish setting up ${who.name} first.`);
    if (!own && sharedVerdict({ kind, args, chief: false, effect: undefined }, "bot") !== "allow")
      throw refused(`${who.name} is someone else's bot: use this with a bot of your own.`);
  }

  const find = async (conversationId: string, clientRequestId: string) =>
    (
      await db
        .select()
        .from(message)
        .where(
          and(
            eq(message.conversationId, conversationId),
            eq(message.clientRequestId, clientRequestId),
          ),
        )
    )[0];

  async function run(
    actor: ActiveActor,
    where: CommandWhere,
    input: CommandInput,
  ): Promise<{ conversationId: string; messages: Message[] }> {
    let parsed: ParsedCommand | undefined;
    const command = () => {
      if (parsed) return parsed;
      const r = parseCommand(input.text, { timezone: input.timezone });
      if (!r) throw invalid("That is not a command.");
      if (!r.ok) throw invalid(r.problem, r.usage);
      if (r.command.def.runner !== "server") throw invalid(`/${r.command.def.name} runs here.`);
      return (parsed = r.command);
    };
    const place = await placeOf(actor, where, command);
    const { conversationId, who } = place;
    const replyId = `${input.clientRequestId}:result`;
    const reply = (
      userRow: Message,
      name: string,
      content: string,
      meta: object = {},
      output?: Outcome["output"],
    ) =>
      insertMessage(db, conversationId, {
        ownerUserId: actor.userId,
        role: "assistant",
        content,
        status: "complete",
        botId: who.id,
        botVersion: who.version,
        parentMessageId: userRow.parentMessageId,
        clientRequestId: replyId,
        meta: { ...meta, command: { name, of: userRow.id, ...(output ? { output } : {}) } },
      });
    const done = (messages: Message[]) => {
      events.publish([actor.userId], topics.conversations, topics.conversation(conversationId));
      return { conversationId, messages };
    };

    // A send that came twice: answer with what is stored, never run it again.
    const sent = await find(conversationId, input.clientRequestId);
    if (sent) {
      const answered = await find(conversationId, replyId);
      return done([
        sent,
        answered ??
          (await reply(
            sent,
            command().def.name,
            "⚠️ This command may not have finished. Check before you send it again.",
          )),
      ]);
    }

    const parsedCommand = command();
    await gate(actor, who, parsedCommand);
    if (input.parentMessageId) {
      const [parent] = await db
        .select({ id: message.id })
        .from(message)
        .where(
          and(eq(message.id, input.parentMessageId), eq(message.conversationId, conversationId)),
        );
      if (!parent) throw new AccessError("NOT_FOUND");
    }
    const name = parsedCommand.def.name;
    let asked: Message;
    try {
      asked = await insertMessage(db, conversationId, {
        ownerUserId: actor.userId,
        role: "user",
        content: input.text.trim(),
        status: "complete",
        parentMessageId: input.parentMessageId ?? null,
        clientRequestId: input.clientRequestId,
        meta: { command: { name } },
      });
    } catch (e) {
      // The same send, arriving at the same time: the other one runs it.
      const other =
        sqlstate(e) === "23505" ? await find(conversationId, input.clientRequestId) : null;
      if (!other) throw e;
      return done([other]);
    }
    let answer: Message;
    try {
      const out = await runAction(parsedCommand.action, {
        ...deps.context(actor, place, input.text.trim()),
        timezone: input.timezone,
      });
      answer = await reply(
        asked,
        name,
        out.content,
        {
          ...(out.receipts.length ? { receipts: out.receipts } : {}),
          ...(out.polls[0] ? { poll: out.polls[0] } : {}),
        },
        out.output,
      );
    } catch (e) {
      // A store's own refusal (a task rule, a memory limit) is said in its words.
      const why = (e as { safe?: unknown }).safe;
      if (typeof why !== "string")
        console.error(`command failed command=${name} name=${(e as Error | undefined)?.name}`);
      answer = await reply(
        asked,
        name,
        `⚠️ ${typeof why === "string" ? why : "The command failed. Nothing more was done."}`,
      );
    }
    return done([asked, answer]);
  }

  return { run };
}
export type Commands = ReturnType<typeof createCommands>;

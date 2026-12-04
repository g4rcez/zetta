import { mentionToken } from "@zetta/core/mentions";

import type { ActiveActor } from "../../identity/access";
import type { AgendaService } from "../../agenda/service";
import type { Memory } from "../../memory/service";
import type { Routines } from "../../features/routines";
import type { TaskStore } from "../../tasks/store";
import { defuse } from "../../discussions/prompt";
import { runMyRoutine } from "../my-routine";
import { pollBody, type Poll } from "../polls";
import type { LoopStore } from "../loops";
import type { Receipt } from "../service";
import type { ToolCall } from "../tools";
import type { Action } from "./parse";

/** What a command leaves in the chat: the bot's message, and what hangs on it. */
export type Outcome = {
  content: string;
  receipts: Receipt[];
  polls: Poll[];
  /** What a plugin answered: outside content, kept apart from the bot's own words. */
  output?: { title: string; text: string };
};

/** What running one block gave (see `runTools` in the chat service). */
export type CallResult = {
  notes: string[];
  views: string[];
  receipts: Receipt[];
  polls: Poll[];
  results: string[];
};

export type RunContext = {
  actor: ActiveActor;
  who: Parameters<typeof runMyRoutine>[2];
  conversationId: string;
  /** The person's timezone: times are shown on their clock. */
  timezone: string;
  /** Runs a block as the bot would, with the person's typed line as the approval. */
  runCall(call: ToolCall): Promise<CallResult>;
  stopLoop(id: string): Promise<void>;
  /** A new bot on the same engine and model as the one that runs the command. */
  createBot(v: {
    name: string;
    description: string;
  }): Promise<{ id: string; name: string; avatar: Receipt["avatar"] }>;
  /** A room of the person, opened quiet: nobody is woken until they post. Absent: no rooms on this server. */
  openRoom?:
    | ((v: { title: string; members: string[]; goal: string }) => Promise<{
        discussion: { id: string; title: string };
        created: boolean;
        members: { id: string; name: string }[];
      }>)
    | undefined;
  tasks?: TaskStore | undefined;
  agenda?: AgendaService | undefined;
  routines?: Routines | undefined;
  memory?: Memory | undefined;
  loops?: LoopStore | undefined;
};

const OUTPUT_MAX = 8000;
const LIST_MAX = 20;
const WEEK = 7 * 86_400_000;
const DAY = 86_400_000;

const said = (content: string, receipts: Receipt[] = []): Outcome => ({
  content,
  receipts,
  polls: [],
});
const unavailable = (what: string) => said(`⚠️ ${what} is not available on this server.`);
/** A title inside a link or a line: one line, no fence, no bracket that would end the link. */
const label = (title: string) =>
  defuse(title).replace(/\s+/g, " ").replace(/[[\]]/g, "").slice(0, 120);
const list = (heading: string, lines: string[], empty: string) => {
  if (!lines.length) return said(empty);
  const more = lines.length - LIST_MAX;
  return said(
    [
      heading,
      "",
      ...lines.slice(0, LIST_MAX).map((l) => `- ${l}`),
      ...(more > 0 ? ["", `${more} more not shown.`] : []),
    ].join("\n"),
  );
};

const clock = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(at);

/** The block's own words, as the bot's reply. A refusal that only told the bot is told to the person instead. */
function fromCall(call: ToolCall, r: CallResult): Outcome {
  let output: Outcome["output"];
  if (call.kind === "plugin") {
    const head = `${call.args.plugin}.${call.args.tool}:\n`;
    const answer = r.results.find((x) => x.startsWith(head));
    if (answer)
      output = {
        title: `${call.args.plugin}.${call.args.tool}`,
        text: answer.slice(head.length, head.length + OUTPUT_MAX),
      };
  }
  const content =
    [...r.notes, ...r.views, ...r.polls.map(pollBody)].filter(Boolean).join("\n\n") ||
    (r.results.length ? `⚠️ ${defuse(r.results.join("\n")).slice(0, 600)}` : "Done.");
  return { content, receipts: r.receipts, polls: r.polls, ...(output ? { output } : {}) };
}

export async function runAction(action: Action, ctx: RunContext): Promise<Outcome> {
  const { actor, who } = ctx;
  switch (action.do) {
    case "call": {
      const out = fromCall(action.call, await ctx.runCall(action.call));
      const { call } = action;
      // The bot's note gives the time in UTC; the person reads their own clock.
      if (call.kind === "agenda" && call.args.action === "add" && out.receipts.length)
        out.content = `📅 Reminder set: “${label(call.args.title)}”, ${clock(new Date(call.args.start), ctx.timezone)}.`;
      return out;
    }

    case "task": {
      if (!ctx.tasks) return unavailable("The task board");
      // No bot on it: nothing follows it up and nothing is woken when it moves.
      const made = await ctx.tasks.create(
        actor,
        { title: action.title },
        { conversationId: ctx.conversationId },
      );
      return said(`📋 Added your task “${label(made.title)}”.`, [
        { kind: "task", id: made.id, text: made.title },
      ]);
    }

    case "tasks": {
      if (!ctx.tasks) return unavailable("The task board");
      const open = (await ctx.tasks.list(actor)).filter(
        (t) => t.status !== "done" && !t.parentTaskId,
      );
      return list(
        `📋 Open tasks (${open.length})`,
        open.map(
          (t) =>
            `[${label(t.title)}](/tasks/${t.id})${t.status === "backlog" ? "" : ` · ${t.status.replace("_", " ")}`}`,
        ),
        "📋 No open tasks.",
      );
    }

    case "done": {
      if (!ctx.tasks) return unavailable("The task board");
      const wanted = action.title.toLowerCase();
      const open = (await ctx.tasks.list(actor)).filter((t) => t.status !== "done");
      const exact = open.filter((t) => t.title.toLowerCase() === wanted);
      const found = exact.length
        ? exact
        : open.filter((t) => t.title.toLowerCase().includes(wanted));
      if (!found.length) return said(`⚠️ No open task matches “${label(action.title)}”.`);
      if (found.length > 1)
        return list(
          "⚠️ More than one open task matches. Write more of the title:",
          found.map((t) => `[${label(t.title)}](/tasks/${t.id})`),
          "",
        );
      const [task] = found;
      // Straight to the store: no done check (a model call) and nobody is woken for the person's own click.
      await ctx.tasks.update(actor, task!.id, { status: "done" }, { by: "command" });
      return said(`✅ Done: “${label(task!.title)}”.`, [
        { kind: "task", id: task!.id, text: task!.title },
      ]);
    }

    case "agenda": {
      if (!ctx.agenda) return unavailable("The Agenda");
      const now = Date.now();
      const items = await ctx.agenda.list(actor, new Date(now - DAY / 2), new Date(now + WEEK));
      return list(
        "📅 The next 7 days",
        items.map(
          (i) => `${clock(i.startAt, ctx.timezone)} · [${label(i.title)}](/agenda?item=${i.id})`,
        ),
        "📅 Nothing in the next 7 days.",
      );
    }

    case "routines": {
      if (!ctx.routines) return unavailable("Routines");
      const mine = (await ctx.routines.list(actor, "all")).filter((r) => r.botId === who.id);
      return list(
        `🗓 Routines of ${label(who.name)}`,
        mine.map(
          (r) => `[${label(r.title)}](/routines?routine=${r.id})${r.paused ? " · paused" : ""}`,
        ),
        `🗓 ${label(who.name)} has no routines.`,
      );
    }

    case "remember": {
      if (!ctx.memory) return unavailable("Memory");
      const saved = await ctx.memory.remember(
        actor.userId,
        { content: action.text, botId: who.id, target: "notes" },
        { by: "user" },
      );
      const { slug, title } = saved.page;
      return said(
        saved.created
          ? `🧠 Saved to ${label(who.name)}'s memory: [${label(title)}](/memory/${slug}).`
          : `🧠 Already in memory: [${label(title)}](/memory/${slug}).`,
        [{ kind: "memory", id: slug, text: title.slice(0, 120), created: saved.created }],
      );
    }

    case "recall": {
      if (!ctx.memory) return unavailable("Memory");
      const hits = await ctx.memory.search(
        { userId: actor.userId, botId: who.id },
        action.query,
        8,
      );
      return list(
        `🧠 In memory for “${label(action.query)}”`,
        hits.map((h) => `[${label(h.title)}](/memory/${h.slug})`),
        `🧠 Nothing in memory matches “${label(action.query)}”.`,
      );
    }

    case "new-bot": {
      const made = await ctx.createBot({ name: action.name, description: action.description });
      return said(
        `🤖 Created ${mentionToken("bot", made.id, made.name)}, on the same engine and model as ${label(who.name)}. Give it instructions in [its settings](/bots/${made.id}/settings).`,
        [{ kind: "bot", id: made.id, text: made.name, avatar: made.avatar ?? null }],
      );
    }

    case "new-room": {
      if (!ctx.openRoom) return unavailable("Rooms");
      const room = await ctx.openRoom(action);
      const { id, title } = room.discussion;
      const link = mentionToken("room", id, title);
      const receipts: Receipt[] = [{ kind: "discussion", id, text: title }];
      if (!room.created)
        return said(`💬 A room with that title is already open: ${link}.`, receipts);
      return said(
        `💬 Opened ${link} with ${room.members.map((m) => mentionToken("bot", m.id, m.name)).join(", ")}. Nobody is working yet: post there to start.`,
        receipts,
      );
    }

    case "goal-stop": {
      const active = await ctx.loops?.active(ctx.conversationId);
      if (!active) return said("🔁 There is no goal running in this chat.");
      await ctx.stopLoop(active.id);
      return said("🔁 Goal stopped.");
    }
  }
}

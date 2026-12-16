/**
 * What a bot learns about raising things with one person. The person marks a card the bot raised Useful or Not useful; each mark becomes
 * one line of a short list the bot reads before it raises something (one of its notes: a `solo` memory item tagged `raising`, see
 * features/knowledge.ts). A bot whose last everyday items all went unanswered or were marked Not useful stops raising everyday items for
 * that person, and one card says so, until the person turns it back on.
 *
 * The list is written here, not through the memory service: a person keeps it for a bot they may not own (a shared bot), which the
 * service refuses, and nothing in it is a document to search. Every line passes the same screen as any note replayed into a prompt.
 */
import { ATTENTION_MARKS, type AttentionMark, type Urgency } from "@zetta/core/attention-kinds";
import { RAISING_LIST, RAISING_TAG } from "@zetta/core/brief";
import type { Database } from "@zetta/db";
import { and, desc, eq, gt, inArray, ne, sql } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { attentionItem } from "@zetta/db/schema/features";
import { memoryItem } from "@zetta/db/schema/memory";
import { userPreference } from "@zetta/db/schema/preferences";
import { closeAttentionKey, raiseAttention } from "../features/attention";
import { unsafeMemory } from "../features/knowledge";
import { canSeeBot } from "../chat/bot-visibility";
import { AccessError } from "../identity/access";
import { readSetting, type SettingsReader } from "../settings/service";

type Db = Pick<Database, "select" | "insert" | "update">;

/** The kinds a bot raises by its own choice (a task for the person, a hand-off, `@user`). The streak and the pause count only these. */
export const BOT_RAISED_KINDS = ["task_ask", "bot_ask"] as const;
/** An everyday item nobody opened or answered in this long counts as ignored. */
export const UNANSWERED_MS = 24 * 60 * 60_000;

export const raisingSlug = (botId: string) => `${RAISING_TAG}-${botId}`;
export const pausedKey = (botId: string) => `raising-paused:${botId}`;
export const isAttentionMark = (v: unknown): v is AttentionMark =>
  typeof v === "string" && (ATTENTION_MARKS as readonly string[]).includes(v);

const MARK_WORDS: Record<AttentionMark, string> = { useful: "Useful", not_useful: "Not useful" };
/** One line of the list: what the person said, and what the card was about, on one line. */
export const markLine = (mark: AttentionMark, title: string) =>
  `${MARK_WORDS[mark]}: ${title.replace(/\s+/g, " ").trim()}`.slice(0, RAISING_LIST.lineChars);
/** The part of a line after its mark, to find an earlier line about the same thing. */
const subjectOf = (line: string) => line.replace(/^(useful|not useful):\s*/i, "").toLowerCase();

/** The lines as they are kept: trimmed, one per line, no blank or unsafe line, each once, at most `RAISING_LIST.lines`. */
export function boundLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim().slice(0, RAISING_LIST.lineChars);
    if (!line || unsafeMemory(line) || out.includes(line)) continue;
    out.push(line);
    if (out.length >= RAISING_LIST.lines) break;
  }
  return out;
}

/** The list with a new mark on top. An earlier line about the same card title is replaced, so changing a mark never repeats it. */
export function withMark(lines: readonly string[], mark: AttentionMark, title: string): string[] {
  const line = markLine(mark, title);
  const subject = subjectOf(line);
  return boundLines([line, ...lines.filter((l) => subjectOf(l) !== subject)]);
}

const listText = (lines: readonly string[]) => lines.map((l) => `- ${l}`).join("\n");
const parseList = (content: string) =>
  content
    .split("\n")
    .map((l) => l.replace(/^\s*-\s*/, "").trim())
    .filter(Boolean);

/** The bots this person paused for raising everyday items. */
async function pausedBots(db: Pick<Database, "select">, userId: string): Promise<string[]> {
  const [row] = await db
    .select({ ids: userPreference.raisingPausedBots })
    .from(userPreference)
    .where(eq(userPreference.ownerUserId, userId));
  return row?.ids ?? [];
}

/** Pauses or turns back on a bot's everyday items for this person. Catch up's "Turn back on" calls it with `false`. */
export async function setRaisingPaused(db: Db, userId: string, botId: string, paused: boolean) {
  const change = paused
    ? sql`case when ${botId}::uuid = any(${userPreference.raisingPausedBots}) then ${userPreference.raisingPausedBots} else array_append(${userPreference.raisingPausedBots}, ${botId}::uuid) end`
    : sql`array_remove(${userPreference.raisingPausedBots}, ${botId}::uuid)`;
  await db
    .insert(userPreference)
    .values({ ownerUserId: userId, raisingPausedBots: paused ? [botId] : [] })
    .onConflictDoUpdate({
      target: userPreference.ownerUserId,
      set: { raisingPausedBots: change, updatedAt: new Date() },
    });
}

/**
 * Whether the bot's last `n` everyday items for this person all went badly: marked Not useful, or still unopened and unanswered a day
 * later. Only items raised after the last pause count, so turning a bot back on starts it with a clean slate.
 */
export async function badStreak(
  db: Pick<Database, "select">,
  userId: string,
  botId: string,
  n: number,
  now = new Date(),
): Promise<boolean> {
  const [lastPause] = await db
    .select({ at: attentionItem.createdAt })
    .from(attentionItem)
    .where(
      and(
        eq(attentionItem.ownerUserId, userId),
        eq(attentionItem.kind, "raising_paused"),
        eq(attentionItem.subjectId, botId),
      ),
    )
    .orderBy(desc(attentionItem.createdAt))
    .limit(1);
  const rows = await db
    .select({
      feedback: attentionItem.feedback,
      status: attentionItem.status,
      readAt: attentionItem.readAt,
      createdAt: attentionItem.createdAt,
    })
    .from(attentionItem)
    .where(
      and(
        eq(attentionItem.ownerUserId, userId),
        eq(attentionItem.botId, botId),
        inArray(attentionItem.kind, [...BOT_RAISED_KINDS]),
        eq(attentionItem.urgency, "today"),
        lastPause ? gt(attentionItem.createdAt, lastPause.at) : undefined,
      ),
    )
    .orderBy(desc(attentionItem.createdAt), desc(attentionItem.id))
    .limit(n);
  if (rows.length < n) return false;
  return rows.every(
    (r) =>
      r.feedback === "not_useful" ||
      (r.feedback === null &&
        r.status === "open" &&
        r.readAt === null &&
        +now - +r.createdAt >= UNANSWERED_MS),
  );
}

export type RaisingDeps = {
  db: Database;
  settings?: SettingsReader | undefined;
  now?: () => Date;
};

export function createRaising({ db, settings, now = () => new Date() }: RaisingDeps) {
  /** Stops the bot from raising everyday items for this person, with the one card that says so. */
  async function pause(userId: string, botId: string, n: number) {
    await setRaisingPaused(db, userId, botId, true);
    const [b] = await db.select({ name: bot.name }).from(bot).where(eq(bot.id, botId));
    const name = b?.name ?? "A bot";
    await raiseAttention(db, userId, {
      kind: "raising_paused",
      subjectId: botId,
      botId,
      title: `${name} stopped raising everyday items`,
      detail: `The last ${n} items ${name} raised for you got no answer or were marked Not useful. It keeps doing its work; things that cannot wait still reach you, and the rest waits for your brief.`,
      nextAction:
        "Turn it back on when you want these items again. Its list of what is worth raising is on the bot's page.",
      resultLink: `/bots/${botId}/settings?tab=skills`,
      source: "bot",
      sourceKey: pausedKey(botId),
    });
  }

  /** Looks at the bot's streak and pauses it when it went badly. Says whether the bot is paused now. */
  async function check(userId: string, botId: string): Promise<boolean> {
    if ((await pausedBots(db, userId)).includes(botId)) return true;
    const n = await readSetting(settings, "raiseQuietAfter");
    if (!(await badStreak(db, userId, botId, n, now()))) return false;
    await pause(userId, botId, n);
    return true;
  }

  async function readList(userId: string, botId: string) {
    const [row] = await db
      .select({ id: memoryItem.id, content: memoryItem.content, version: memoryItem.version })
      .from(memoryItem)
      .where(
        and(
          eq(memoryItem.ownerUserId, userId),
          eq(memoryItem.slug, raisingSlug(botId)),
          ne(memoryItem.status, "archived"),
        ),
      );
    return row;
  }

  /** Writes the bot's list for this person (an empty list keeps the item, empty, so the bot's notes show nothing for it). */
  async function writeList(
    userId: string,
    botId: string,
    lines: readonly string[],
    by: "user" | "system",
  ) {
    const content = listText(boundLines(lines));
    const [cur] = await db
      .select({ id: memoryItem.id })
      .from(memoryItem)
      .where(and(eq(memoryItem.ownerUserId, userId), eq(memoryItem.slug, raisingSlug(botId))));
    if (cur) {
      await db
        .update(memoryItem)
        .set({
          content,
          status: "current",
          updatedBy: by,
          version: sql`${memoryItem.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(memoryItem.id, cur.id));
      return;
    }
    await db.insert(memoryItem).values({
      ownerUserId: userId,
      slug: raisingSlug(botId),
      title: "What is worth raising with me",
      howto: "Read before you add a task for the person, hand off to them or write @user.",
      content,
      type: "solo",
      tags: [RAISING_TAG],
      authorBotId: botId,
      // The bot reads it; only the person (and the marks) change it.
      botAccess: "read",
      updatedBy: by,
    });
  }

  async function visibleBot(userId: string, botId: string) {
    const [b] = await db
      .select({ id: bot.id, ownerUserId: bot.ownerUserId, visibility: bot.visibility })
      .from(bot)
      .where(eq(bot.id, botId));
    if (!b || !(await canSeeBot(db, userId, b))) throw new AccessError("NOT_FOUND");
  }

  async function list(userId: string, botId: string) {
    await visibleBot(userId, botId);
    const cur = await readList(userId, botId);
    return {
      lines: cur ? parseList(cur.content) : [],
      state: (await pausedBots(db, userId)).includes(botId) ? ("paused" as const) : ("on" as const),
      limits: RAISING_LIST,
    };
  }

  return {
    check,

    /**
     * Whether a bot may raise an item of this urgency for this person now. A `now` item always may. An everyday item may not while the bot is
     * paused, and a bad streak pauses it here (one card).
     */
    async mayRaise(userId: string, botId: string, urgency: Urgency): Promise<boolean> {
      if (urgency === "now") return true;
      return !(await check(userId, botId));
    },

    /** The person marks a card a bot raised. The mark goes on the card and on top of the bot's list for this person. */
    async mark(userId: string, cardId: string, mark: AttentionMark) {
      const [card] = await db
        .select({ id: attentionItem.id, botId: attentionItem.botId, title: attentionItem.title })
        .from(attentionItem)
        .where(and(eq(attentionItem.id, cardId), eq(attentionItem.ownerUserId, userId)));
      if (!card?.botId) throw new AccessError("NOT_FOUND");
      await db
        .update(attentionItem)
        .set({ feedback: mark })
        .where(and(eq(attentionItem.id, cardId), eq(attentionItem.ownerUserId, userId)));
      const cur = await readList(userId, card.botId);
      await writeList(
        userId,
        card.botId,
        withMark(cur ? parseList(cur.content) : [], mark, card.title),
        "system",
      );
      const paused = mark === "not_useful" ? await check(userId, card.botId) : false;
      return { ok: true as const, mark, paused };
    },

    /** The bot's list for this person, and whether it raises everyday items. */
    list,

    /** The person edits the list on the bot's page. */
    async save(userId: string, botId: string, lines: readonly string[]) {
      await visibleBot(userId, botId);
      await writeList(userId, botId, lines, "user");
      return list(userId, botId);
    },

    /** The bot raises everyday items again. Its card, if still open, is closed. */
    async resume(userId: string, botId: string) {
      await setRaisingPaused(db, userId, botId, false);
      await closeAttentionKey(db, userId, pausedKey(botId), "resolved");
      return { ok: true as const };
    },
  };
}

export type Raising = ReturnType<typeof createRaising>;

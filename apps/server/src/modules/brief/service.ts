/**
 * The brief. On the server's tick, for each person with a Chief in this workspace, it looks whether one of
 * their brief times is due; if so it reads where things stand and the Chief writes one message in its "Brief" chat, or nothing when nothing
 * changed and nothing waits. No model runs and nothing is changed.
 */
import type { CatchUpItem } from "@zetta/core/catch-up";
import type { Database } from "@zetta/db";
import { and, eq, sql } from "@zetta/db/query";
import { bot, conversation } from "@zetta/db/schema/chat";
import { chiefBrief } from "@zetta/db/schema/features";
import { chiefShare } from "@zetta/db/schema/workspaces";
import { insertMessage } from "../chat/messages";
import { agentsPaused } from "../preferences/agents-state";
import { readSetting, type SettingsReader } from "../settings/service";
import { chiefFor } from "../workspaces/chief";
import { botNames, briefText, readBriefState, shouldSpeak, stateDigest } from "./compose";
import { dueSlot, readSchedule } from "./schedule";

export const BRIEF_CHAT_TITLE = "Brief";
/** With no earlier brief, what finished or failed in this long before the first one is reported. */
const FIRST_LOOKBACK_MS = 24 * 60 * 60_000;

export type BriefDeps = {
  db: Database;
  /** The person's Catch up queue, ranked (`buildQueue` with a background actor). */
  queue: (userId: string) => Promise<CatchUpItem[]>;
  settings?: SettingsReader | undefined;
  now?: () => Date;
};

export type BriefResult = "off" | "no_chief" | "not_due" | "paused" | "silent" | "written";

export function createBriefService({ db, queue, settings, now = () => new Date() }: BriefDeps) {
  /** The people of this workspace who have a Chief: owners of a Chief bot, and people someone shared a Chief with. */
  async function people(): Promise<string[]> {
    const own = await db
      .selectDistinct({ id: bot.ownerUserId })
      .from(bot)
      .where(and(eq(bot.kind, "chief"), eq(bot.archived, false)));
    const shared = await db.selectDistinct({ id: chiefShare.userId }).from(chiefShare);
    return [...new Set([...own, ...shared].map((r) => r.id))];
  }

  async function stateRow(userId: string) {
    const [row] = await db.select().from(chiefBrief).where(eq(chiefBrief.ownerUserId, userId));
    return row;
  }

  async function remember(
    userId: string,
    v: Partial<Omit<typeof chiefBrief.$inferInsert, "ownerUserId" | "workspaceId">>,
  ) {
    await db
      .insert(chiefBrief)
      .values({ ownerUserId: userId, ...v })
      .onConflictDoUpdate({
        target: [chiefBrief.workspaceId, chiefBrief.ownerUserId],
        set: { ...v, updatedAt: new Date() },
      });
  }

  /** The Chief's "Brief" chat for this person: the one used last, or a new one. */
  async function chatFor(userId: string, chiefId: string, known: string | null) {
    if (known) {
      const [c] = await db
        .select({ id: conversation.id })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, known),
            eq(conversation.ownerUserId, userId),
            eq(conversation.botId, chiefId),
          ),
        );
      if (c) return c.id;
    }
    const [c] = await db
      .insert(conversation)
      .values({
        ownerUserId: userId,
        botId: chiefId,
        title: BRIEF_CHAT_TITLE,
        titleSource: "manual",
      })
      .returning({ id: conversation.id });
    return c!.id;
  }

  /** One person: write their brief if a time is due. */
  async function briefFor(userId: string, opts: { force?: boolean } = {}): Promise<BriefResult> {
    const at = now();
    const schedule = await readSchedule(db, userId);
    const row = await stateRow(userId);
    const slot = opts.force
      ? { at, first: true }
      : dueSlot(at, schedule, schedule.timezone, row?.slotAt ?? null);
    if (!slot) return schedule.mode === "on" ? "not_due" : "off";
    // "Pause all agents": nothing is written, and this time counts as handled, so "resume" does not write it late.
    if (await agentsPaused(db, userId)) {
      await remember(userId, { slotAt: slot.at });
      return "paused";
    }
    const chief = await chiefFor(db, userId);
    if (!chief) {
      await remember(userId, { slotAt: slot.at });
      return "no_chief";
    }
    const since = row?.sentAt ?? new Date(+slot.at - FIRST_LOOKBACK_MS);
    const state = await readBriefState(db, userId, since, await queue(userId));
    const digest = stateDigest(state);
    if (!shouldSpeak(state, row?.digest ?? "", slot.first)) {
      // Nothing to say. What waits is remembered all the same, so a later time compares with what is true now.
      await remember(userId, { slotAt: slot.at, digest });
      return "silent";
    }
    const conversationId = await chatFor(userId, chief.id, row?.conversationId ?? null);
    await insertMessage(db, conversationId, {
      ownerUserId: userId,
      role: "assistant",
      content: briefText(state, await botNames(db, state)),
      botId: chief.id,
      botVersion: chief.version,
    });
    await db
      .update(conversation)
      .set({ updatedAt: at })
      .where(eq(conversation.id, conversationId))
      .catch(() => {});
    await remember(userId, { slotAt: slot.at, sentAt: at, digest, conversationId });
    return "written";
  }

  return {
    briefFor,
    /** The ticker's unit: everyone in this workspace whose time is due. One person's failure does not stop the others. */
    async tick() {
      if ((await readSetting(settings, "chiefBrief")) !== "on") return;
      let failure: unknown;
      for (const userId of await people())
        await briefFor(userId).catch((e: unknown) => {
          failure ??= e;
        });
      if (failure !== undefined) throw failure;
    },
  };
}

export type BriefService = ReturnType<typeof createBriefService>;

/** The ticker asks this unit only when someone in the workspace has a Chief (ticker/units.ts). */
export const briefWork = () =>
  sql`exists (select 1 from ${bot} where ${bot.kind} = 'chief' and not ${bot.archived}) or exists (select 1 from ${chiefShare})`;

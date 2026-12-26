import type { Database } from "@zetta/db";
import { and, eq, inArray, sql } from "@zetta/db/query";
import { attentionItem } from "@zetta/db/schema/features";
import { urgencyOf, type AttentionKind, type Urgency } from "@zetta/core/attention-kinds";
import type { WorkData } from "@zetta/core/work-suggestions";
import { topics } from "@zetta/core/live-topics";
import { events } from "../events/bus";

/** The card list, the rail counts and the bots' "needs you" status change together. */
const changed = (ownerUserId: string) =>
  events.publish([ownerUserId], topics.attention, topics.botStatus);

type Card = typeof attentionItem.$inferSelect;
/**
 * Told once when a `now` card is new (not when a live card repeats). The live channel already makes every open web app, desktop app and
 * phone app read the cards again and alert for a `now` one at once; a sender that reaches a device with no app open (Web Push) listens
 * here. A listener that fails never breaks the raise.
 */
const nowListeners = new Set<(ownerUserId: string, card: Card) => void>();
export function onNowAttention(listener: (ownerUserId: string, card: Card) => void) {
  nowListeners.add(listener);
  return () => void nowListeners.delete(listener);
}
function tellNow(ownerUserId: string, card: Card) {
  if (card.urgency !== "now" || card.occurrences !== 1) return;
  for (const listener of Array.from(nowListeners))
    try {
      listener(ownerUserId, card);
    } catch {
      /* a listener's failure must not fail the card */
    }
}

export type AttentionInput = {
  /** What the card is about. Required, so every producer says whether it is a decision (Inbox) or an update (Activity). */
  kind: AttentionKind;
  /** The routine, loop, task, room, memory page or inbound channel the card is about. */
  subjectId?: string | null;
  title: string;
  detail?: string;
  nextAction?: string;
  botId?: string | null;
  resultLink?: string | null;
  source?: (typeof attentionItem.$inferInsert)["source"];
  completed?: string;
  remaining?: string;
  /** Stable key for the situation (e.g. `routine:<id>:failed`). Repeats update the live card instead of adding another. */
  sourceKey?: string;
  /** A work card's suggested next steps (see core/work-suggestions.ts). */
  work?: WorkData | null;
  /** How soon the person needs it. Absent: the kind's default (`urgencyOf`). */
  urgency?: Urgency;
};

/**
 * Single producer for attention cards. With a sourceKey, a repeating situation reopens/updates one card and bumps `occurrences`;
 * without one, a new card is created. Never changes any run or approval: attention is separate from execution state.
 */
export async function raiseAttention(
  db: Pick<Database, "insert" | "update">,
  ownerUserId: string,
  v: AttentionInput,
) {
  const values = {
    ownerUserId,
    title: v.title.slice(0, 160),
    detail: (v.detail ?? "").slice(0, 4000),
    nextAction: (v.nextAction ?? "").slice(0, 500),
    botId: v.botId ?? null,
    resultLink: v.resultLink ?? null,
    source: v.source ?? "manual",
    kind: v.kind,
    subjectId: v.subjectId ?? null,
    completed: (v.completed ?? "").slice(0, 1000),
    remaining: (v.remaining ?? "").slice(0, 1000),
    sourceKey: v.sourceKey ?? null,
    urgency: v.urgency ?? urgencyOf(v.kind),
    ...(v.work !== undefined && { work: v.work }),
  };
  if (!v.sourceKey) {
    const [row] = await db.insert(attentionItem).values(values).returning();
    changed(ownerUserId);
    tellNow(ownerUserId, row!);
    return row!;
  }
  const [row] = await db
    .insert(attentionItem)
    .values(values)
    .onConflictDoUpdate({
      target: [attentionItem.workspaceId, attentionItem.ownerUserId, attentionItem.sourceKey],
      targetWhere: sql`${attentionItem.sourceKey} is not null and ${attentionItem.status} in ('open', 'acknowledged')`,
      set: {
        title: values.title,
        kind: values.kind,
        subjectId: values.subjectId,
        occurrences: sql`${attentionItem.occurrences} + 1`,
        detail: values.detail,
        // What to do next and where to look follow the newest report, like the text above them.
        nextAction: values.nextAction,
        resultLink: values.resultLink,
        ...(v.work !== undefined && { work: v.work }),
        urgency: values.urgency,
        updatedAt: new Date(),
        status: "open",
        readAt: null,
      },
    })
    .returning();
  changed(ownerUserId);
  tellNow(ownerUserId, row!);
  return row!;
}

/** Closes the live cards that link to `resultLink` once their subject ended (for example a resolved discussion), so they stop showing as noise. */
export async function closeAttention(
  db: Pick<Database, "update">,
  ownerUserId: string,
  resultLink: string,
  status: "resolved" | "cancelled",
) {
  await db
    .update(attentionItem)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(attentionItem.ownerUserId, ownerUserId),
        eq(attentionItem.resultLink, resultLink),
        inArray(attentionItem.status, ["open", "acknowledged"]),
      ),
    );
  changed(ownerUserId);
}

/** Closes the live card of one situation by its `sourceKey` (for example `proposal:<id>` once the proposal is decided). */
export async function closeAttentionKey(
  db: Pick<Database, "update">,
  ownerUserId: string,
  sourceKey: string,
  status: "resolved" | "cancelled",
) {
  await db
    .update(attentionItem)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(attentionItem.ownerUserId, ownerUserId),
        eq(attentionItem.sourceKey, sourceKey),
        inArray(attentionItem.status, ["open", "acknowledged"]),
      ),
    );
  changed(ownerUserId);
}

/** Closes several cards at once by id (one live event for the whole batch). Used when the thing they were about no longer needs the person. */
export async function closeAttentionIds(
  db: Pick<Database, "update">,
  ownerUserId: string,
  ids: readonly string[],
  status: "resolved" | "cancelled",
) {
  if (ids.length === 0) return;
  await db
    .update(attentionItem)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(attentionItem.ownerUserId, ownerUserId),
        inArray(attentionItem.id, [...ids]),
        inArray(attentionItem.status, ["open", "acknowledged"]),
      ),
    );
  changed(ownerUserId);
}

/** Read, acknowledge, resolve or cancel. Resolving requires the item to have been seen (acknowledged) first; cancelling is separate from resolving. */
export type AttentionAction = "read" | "acknowledge" | "resolve" | "cancel" | "reopen";
export async function applyAttentionAction(
  db: Pick<Database, "update" | "select">,
  ownerUserId: string,
  id: string,
  action: AttentionAction,
) {
  const [item] = await db
    .select()
    .from(attentionItem)
    .where(and(eq(attentionItem.id, id), eq(attentionItem.ownerUserId, ownerUserId)));
  if (!item) return undefined;
  const set: Partial<typeof attentionItem.$inferInsert> = { updatedAt: new Date() };
  if (action === "read") set.readAt = new Date();
  else if (action === "acknowledge") {
    set.status = "acknowledged";
    set.readAt = new Date();
  } else if (action === "resolve") {
    if (item.status === "open") set.readAt = new Date();
    set.status = "resolved";
  } else if (action === "cancel") set.status = "cancelled";
  else if (action === "reopen") {
    set.status = "open";
    set.readAt = null;
  }
  const [row] = await db
    .update(attentionItem)
    .set(set)
    .where(and(eq(attentionItem.id, id), eq(attentionItem.ownerUserId, ownerUserId)))
    .returning();
  changed(ownerUserId);
  return row;
}

export async function attentionSummary(db: Pick<Database, "select">, ownerUserId: string) {
  const rows = await db
    .select({
      status: attentionItem.status,
      unread: sql<number>`count(*) filter (where ${attentionItem.readAt} is null)`,
      n: sql<number>`count(*)`,
    })
    .from(attentionItem)
    .where(
      and(
        eq(attentionItem.ownerUserId, ownerUserId),
        // Closed cards stay for good and are not counted here: every open tab asks for this, so it must not read them.
        inArray(attentionItem.status, ["open", "acknowledged"]),
      ),
    )
    .groupBy(attentionItem.status);
  const get = (s: string) => rows.find((r) => r.status === s);
  return {
    open: Number(get("open")?.n ?? 0),
    unread: Number(get("open")?.unread ?? 0),
    acknowledged: Number(get("acknowledged")?.n ?? 0),
  };
}

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { tenant } from "@zetta/db";
import type { Database } from "@zetta/db";
import { and, asc, desc, eq, getTableColumns, inArray, lte, sql } from "@zetta/db/query";
import { keyset, type PageInput } from "../pagination";
import {
  routine,
  routineRun,
  routineTrigger,
  routineTriggerEvent,
} from "@zetta/db/schema/features";
import { AccessError, type ActiveActor } from "../identity/access";
import { PluginError } from "../integrations/plugins/registry";
import { raiseAttention } from "./attention";
import { agentsPaused } from "../preferences/agents-state";
import type { Pollers } from "./routine-pollers";
import { uuidv7 } from "@zetta/core/uuid";
import { some } from "../../ticker/some";
import { APP_EVENTS, type AppEvent, type AppEventName } from "../events/app-events";
import { capEvent } from "./routines";
import { excerptOf, runCheck, type ConditionCheck } from "./routine-trigger-condition";

type Trigger = typeof routineTrigger.$inferSelect;
type TriggerEvent = typeof routineTriggerEvent.$inferSelect;
/** `condition`: in the person's own words, which events start the routine. Empty or absent: every event. */
export type TriggerInput = (
  | { kind: "webhook" }
  | { kind: "gmail"; query: string }
  | { kind: "home_assistant"; entityId: string; to?: string | undefined }
  /** Starts the routine when something happens in the app. `botId`: only when that bot is the one it is about. */
  | { kind: "event"; event: AppEventName; botId?: string | undefined }
) & { condition?: string | undefined };

/** What a person sees of a trigger. Never the secret hash or the poll cursor. */
export type TriggerView = {
  id: string;
  routineId: string;
  kind: Trigger["kind"];
  filter: unknown;
  status: Trigger["status"];
  statusReason: string | null;
  condition: string;
  createdAt: Date;
};
const view = (t: Trigger): TriggerView => ({
  id: t.id,
  routineId: t.routineId,
  kind: t.kind,
  filter: t.filter,
  status: t.status,
  statusReason: t.statusReason,
  condition: t.condition,
  createdAt: t.createdAt,
});

/** What the owner sees of one event a trigger received: a short cut of it, and what became of it. Never the whole event. */
export type TriggerEventView = Pick<
  TriggerEvent,
  "id" | "triggerId" | "excerpt" | "state" | "verdict" | "reason" | "runId" | "receivedAt"
>;
const eventView = (e: TriggerEvent): TriggerEventView => ({
  id: e.id,
  triggerId: e.triggerId,
  excerpt: e.excerpt.slice(0, SHOWN_EXCERPT),
  state: e.state,
  verdict: e.verdict,
  reason: e.reason,
  runId: e.runId,
  receivedAt: e.receivedAt,
});
/** One line of a condition test: what the condition says about an event the trigger already received. */
export type ConditionTestResult = {
  eventId: string;
  receivedAt: Date;
  excerpt: string;
  /** `failed`: the check did not answer, so a real event would start the routine. */
  check: "match" | "no_match" | "failed";
  outcome: "start" | "skip";
  reason: string;
};

const filterOf = (input: TriggerInput) =>
  input.kind === "gmail"
    ? { query: input.query }
    : input.kind === "home_assistant"
      ? { entityId: input.entityId, ...(input.to ? { to: input.to } : {}) }
      : input.kind === "event"
        ? { event: input.event, ...(input.botId ? { botId: input.botId } : {}) }
        : {};

export class TriggerError extends Error {
  /** `UNAVAILABLE`: the first poll failed (plugin not connected, bad query or entity). `safe` says why. */
  constructor(
    readonly code: "LIMIT" | "UNAVAILABLE",
    readonly safe = "",
  ) {
    super(code);
  }
}

/** What the owner may read about a failed poll: a plugin error's own plain text and fix (never its code or a raw error), else a generic line. */
const why = (e: unknown) =>
  (e instanceof PluginError ? [e.safe, e.fix].filter(Boolean).join(" ") : "") ||
  "The poll failed. Check the plugin connection.";

/** Most triggers on one routine, and most runs one trigger may start in an hour and in a day. */
export const MAX_TRIGGERS = 5;
export const MAX_RUNS_PER_HOUR = 30;
export const MAX_RUNS_PER_DAY = 720;
/** Events of one trigger that arrive within this long of the first start one run together. */
export const BURST_WINDOW_MS = 30_000;
/** Most events one run carries. What is left of a larger burst starts the next run. */
export const MAX_BURST_EVENTS = 20;
/** One run's events together stay under the 16 KB a run keeps of what started it (`capEvent`). */
const BURST_BYTES = 15_000;
/** How many of a trigger's last events a condition test reads. */
export const TEST_EVENTS = 5;
/** Events kept for one trigger: the newest ones always, and up to the larger number while they are under an hour old. */
const KEEP_EVENTS = 20;
const KEEP_RECENT_EVENTS = 200;
const SHOWN_EXCERPT = 300;
/** A check claimed this long ago died with its process and is done again. */
const CHECK_STALE_MS = 120_000;
/** Checks of one trigger that run at the same time, and how many one pass does. */
const CHECKS_AT_ONCE = 4;
const CHECKS_PER_PASS = 40;
const OPEN_STATES = ["received", "checking", "waiting"] as const;
const SETTLED_STATES = ["started", "skipped_condition", "skipped_limit", "skipped_off"] as const;
const LIMIT_TEXT = {
  hour: `the limit is ${MAX_RUNS_PER_HOUR} runs an hour`,
  day: `the limit is ${MAX_RUNS_PER_DAY} runs a day`,
} as const;
type Limit = keyof typeof LIMIT_TEXT;
/** How long to wait before polling a kind again, and how many polls in a row may fail before the trigger is marked `failing`. */
const POLL_EVERY_MS = { gmail: 60_000, home_assistant: 30_000 } as const;
const MAX_FAILURES = 5;
/** A poll that crashes midway is tried again after this. */
const LEASE_MS = 120_000;

const hash = (secret: string) => createHash("sha256").update(secret).digest();
const newSecret = () => `zrt_${randomBytes(32).toString("base64url")}`;

type FireEvent = (
  triggerId: string,
  trigger: "webhook" | "event",
  key: string,
  event: unknown,
) => Promise<{ run: typeof routineRun.$inferSelect; replay: boolean } | undefined>;

/** An active trigger of a live routine whose next poll has come. A webhook is never polled. */
const pollDue = (now: Date) =>
  and(
    eq(routineTrigger.status, "active"),
    sql`${routineTrigger.kind} <> 'webhook'`,
    lte(routineTrigger.nextPollAt, now),
    eq(routine.paused, false),
    eq(routine.archived, false),
  );
/** The ticker asks this before `tick` (ticker/units.ts): a poll is due, or an event waits for its check or its burst. */
export const triggersWork = (now: Date) =>
  sql`(${some(
    sql`${routineTrigger} inner join ${routine} on ${routine.id} = ${routineTrigger.routineId}`,
    pollDue(now),
  )} or ${some(routineTriggerEvent, inArray(routineTriggerEvent.state, [...OPEN_STATES]))})`;

type Schedule = (work: () => Promise<unknown>, afterMs: number) => void;
const onTimer: Schedule = (work, afterMs) => {
  const timer = setTimeout(() => void work().catch(() => {}), afterMs);
  timer.unref?.();
};

/**
 * Extra ways to start a routine. A webhook trigger is a URL plus a secret the caller sends as `Authorization: Bearer`; only the hash of the
 * secret is stored, and it is shown once. Every refusal before the secret is proven looks the same, so the route does not tell whether a
 * trigger exists.
 *
 * An event does not start a run at once. It is recorded (`routine_trigger_event`), its condition is checked when the trigger has one, and
 * the events of one trigger that arrive within BURST_WINDOW_MS of the first start one run together. Past the hourly or the daily limit an
 * event is recorded as skipped. The record is the source of truth, so a restart or a second server loses nothing: the worker tick settles
 * what a timer of this process did not.
 */
export function createRoutineTriggers(db: Database, fire: FireEvent) {
  // Set once the plugin service exists (see services.ts). Without it, Gmail and Home Assistant triggers are not polled.
  let pollers: Pollers | undefined;
  // Set in services.ts. Without it a condition cannot be checked, and the event starts the routine with that said.
  let check: ConditionCheck | undefined;
  let windowMs = BURST_WINDOW_MS;
  let schedule: Schedule = onTimer;
  // Callers for one trigger that are waiting their turn in this process, so that a burst does not hold a pool connection each.
  const waiting = new Map<string, Promise<unknown>>();
  const oneAtATime = <T>(key: string, job: () => Promise<T>): Promise<T> => {
    const run = (waiting.get(key) ?? Promise.resolve()).then(job);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    waiting.set(key, tail);
    void tail.then(() => {
      if (waiting.get(key) === tail) waiting.delete(key);
    });
    return run;
  };
  /** Which limit the trigger has reached, counting the runs it started in the last hour and the last day. */
  const limitOf = async (on: Pick<Database, "select">, triggerId: string) => {
    const [n = { hour: 0, day: 0 }] = await on
      .select({
        hour: sql<number>`count(*) filter (where ${routineRun.startedAt} > now() - interval '1 hour')::int`,
        day: sql<number>`count(*)::int`,
      })
      .from(routineRun)
      .where(
        and(
          eq(routineRun.triggerId, triggerId),
          sql`${routineRun.startedAt} > now() - interval '1 day'`,
        ),
      );
    return n.hour >= MAX_RUNS_PER_HOUR
      ? ("hour" as const)
      : n.day >= MAX_RUNS_PER_DAY
        ? ("day" as const)
        : undefined;
  };
  const ownedRoutine = async (actor: ActiveActor, routineId: string) => {
    const [r] = await db
      .select({ id: routine.id })
      .from(routine)
      .where(and(eq(routine.id, routineId), eq(routine.ownerUserId, actor.userId)));
    if (!r) throw new AccessError("NOT_FOUND");
  };
  const ownedTrigger = async (actor: ActiveActor, routineId: string, id: string) => {
    const [t] = await db
      .select()
      .from(routineTrigger)
      .where(
        and(
          eq(routineTrigger.id, id),
          eq(routineTrigger.routineId, routineId),
          eq(routineTrigger.ownerUserId, actor.userId),
        ),
      );
    if (!t) throw new AccessError("NOT_FOUND");
    return t;
  };

  /**
   * Deletes the settled events of a trigger past the newest KEEP_EVENTS (past KEEP_RECENT_EVENTS while they are under an hour old, so
   * a caller that repeats a key soon after is still recognised). An event may hold personal data: only what the recent list and a
   * condition test read is kept.
   */
  const prune = (triggerId: string) =>
    db.execute(sql`
      delete from ${routineTriggerEvent}
      where ${routineTriggerEvent.triggerId} = ${triggerId}
        and ${inArray(routineTriggerEvent.state, [...SETTLED_STATES])}
        and ${routineTriggerEvent.id} in (
          select x.id from (
            select e.id, e.received_at, row_number() over (order by e.received_at desc, e.id desc) as n
            from ${routineTriggerEvent} e where e.trigger_id = ${triggerId}
          ) x
          where x.n > ${KEEP_RECENT_EVENTS} or (x.n > ${KEEP_EVENTS} and x.received_at < now() - interval '1 hour')
        )`);

  /**
   * Checks the condition of the trigger's events that wait for it, a few at a time. Each event is claimed with one atomic update, so
   * two servers never check the same one. No match: the event is settled as skipped and starts nothing. A check that fails or times out
   * lets the event through (`unchecked`) with the reason kept. Never throws.
   */
  async function checkPass(t: Trigger) {
    for (let done = 0; done < CHECKS_PER_PASS;) {
      const claimed = await db
        .update(routineTriggerEvent)
        .set({ state: "checking", checkingAt: new Date() })
        .where(
          sql`${routineTriggerEvent.id} in (
            select e.id from ${routineTriggerEvent} e
            where e.trigger_id = ${t.id}
              and (e.state = 'received' or (e.state = 'checking' and e.checking_at < ${new Date(Date.now() - CHECK_STALE_MS).toISOString()}::timestamptz))
            order by e.received_at, e.id
            limit ${CHECKS_AT_ONCE}
            for update skip locked
          )`,
        )
        .returning();
      if (!claimed.length) return;
      done += claimed.length;
      await Promise.all(
        claimed.map(async (e) => {
          const got = await runCheck(check, t.ownerUserId, t.condition, e.excerpt);
          await db
            .update(routineTriggerEvent)
            .set(
              got.verdict === "no_match"
                ? {
                    state: "skipped_condition",
                    verdict: "no_match",
                    reason: got.reason,
                    payload: null,
                  }
                : { state: "waiting", verdict: got.verdict, reason: got.reason },
            )
            .where(and(eq(routineTriggerEvent.id, e.id), eq(routineTriggerEvent.state, "checking")))
            .catch(() => {});
        }),
      );
    }
  }

  // The pass of this process that is checking a trigger's events: the next caller waits for it, so a burst is not started while one
  // of its events is still being checked here.
  const checks = new Map<string, Promise<void>>();
  const checkPending = (t: Trigger) => {
    const pass = (checks.get(t.id) ?? Promise.resolve()).then(() => checkPass(t)).catch(() => {});
    checks.set(t.id, pass);
    void pass.then(() => {
      if (checks.get(t.id) === pass) checks.delete(t.id);
    });
    return pass;
  };

  /**
   * Starts one run for the events of the trigger that wait, the oldest first, up to MAX_BURST_EVENTS and BURST_BYTES. The count of the
   * trigger's runs and the start are one step: a transaction-scoped advisory lock on the trigger is held until the run is claimed, and
   * the run is committed by then, so the next caller, in this process or another, counts it. Past a limit every waiting event is
   * settled as skipped. Other triggers are not held back (the key is the trigger's id). Returns how many events it settled.
   */
  const startBurst = (t: Trigger) =>
    oneAtATime(t.id, () =>
      db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`zetta:trigger-cap:${t.id}`}))`,
        );
        const rows = await tx
          .select()
          .from(routineTriggerEvent)
          .where(
            and(eq(routineTriggerEvent.triggerId, t.id), eq(routineTriggerEvent.state, "waiting")),
          )
          .orderBy(asc(routineTriggerEvent.receivedAt), asc(routineTriggerEvent.id))
          .limit(MAX_BURST_EVENTS);
        if (!rows.length) return 0;
        const mark = (ids: string[], set: Partial<TriggerEvent>) =>
          tx
            .update(routineTriggerEvent)
            .set({ ...set, payload: null })
            .where(inArray(routineTriggerEvent.id, ids));
        const limit = await limitOf(tx as never, t.id);
        if (limit) {
          const all = await tx
            .update(routineTriggerEvent)
            .set({
              state: "skipped_limit",
              payload: null,
              reason: `Skipped: ${LIMIT_TEXT[limit]}.`,
            })
            .where(
              and(
                eq(routineTriggerEvent.triggerId, t.id),
                eq(routineTriggerEvent.state, "waiting"),
              ),
            )
            .returning({ id: routineTriggerEvent.id });
          return all.length;
        }
        // The oldest events in a row, as many as fit: what does not fit starts the next run.
        const [first, ...rest] = rows as [TriggerEvent, ...TriggerEvent[]];
        const events = [first];
        let bytes = (JSON.stringify(first.payload) ?? "null").length;
        for (const e of rest) {
          bytes += (JSON.stringify(e.payload) ?? "null").length;
          if (bytes > BURST_BYTES) break;
          events.push(e);
        }
        // One event starts the run as it always did: its own key (a repeat finds the same run) and the event as it came.
        const started = await fire(
          t.id,
          t.kind === "webhook" ? "webhook" : "event",
          events.length === 1 ? first.eventKey : `burst:${first.id}`,
          events.length === 1 ? first.payload : { events: events.map((e) => e.payload) },
        );
        const ids = events.map((e) => e.id);
        if (!started)
          await mark(ids, {
            state: "skipped_off",
            reason: "Skipped: the routine, its trigger or your agents were paused.",
          });
        else await mark(ids, { state: "started", runId: started.run.id });
        return ids.length;
      }),
    );

  /** Checks what waits for a check, then starts runs while the trigger has events whose burst window is over (as of `now`). */
  async function settle(triggerId: string, now = new Date()) {
    const [t] = await db.select().from(routineTrigger).where(eq(routineTrigger.id, triggerId));
    if (!t) return 0;
    await checkPending(t);
    let settled = 0;
    for (let round = 0; round < MAX_RUNS_PER_HOUR + 1; round++) {
      const [due] = await db
        .select({ id: routineTriggerEvent.id })
        .from(routineTriggerEvent)
        .where(
          and(
            eq(routineTriggerEvent.triggerId, t.id),
            eq(routineTriggerEvent.state, "waiting"),
            lte(routineTriggerEvent.receivedAt, new Date(+now - windowMs)),
          ),
        )
        .limit(1);
      if (!due) break;
      const n = await startBurst(t);
      if (!n) break;
      settled += n;
    }
    if (settled) await prune(t.id).catch(() => {});
    return settled;
  }
  /** Triggers whose timer of this process is already set, so a burst sets one timer and not one for each event. */
  const timers = new Set<string>();
  const later = (t: Trigger, afterMs: number) => {
    const key = `${t.id}:${afterMs ? "burst" : "check"}`;
    if (timers.has(key)) return;
    timers.add(key);
    schedule(
      () =>
        tenant.run(t.workspaceId, async () => {
          timers.delete(key);
          await (afterMs ? settle(t.id) : checkPending(t));
        }),
      afterMs,
    );
  };

  type Accepted =
    | { status: "off" }
    | { status: "limited"; limit: Limit }
    | { status: "queued"; event: TriggerEvent; replay: boolean };
  /**
   * Records one event of a trigger. `off`: the routine is paused or gone, nothing is kept. `limited`: the trigger is past a run limit;
   * the event is kept as skipped. Otherwise it waits for its check and its burst. The same `key` twice is the same event (`replay`).
   */
  async function accept(t: Trigger, key: string, event: unknown): Promise<Accepted> {
    const [r] = await db
      .select({ paused: routine.paused, archived: routine.archived })
      .from(routine)
      .where(eq(routine.id, t.routineId));
    if (!r || r.paused || r.archived) return { status: "off" };
    const known = () =>
      db
        .select()
        .from(routineTriggerEvent)
        .where(and(eq(routineTriggerEvent.triggerId, t.id), eq(routineTriggerEvent.eventKey, key)));
    const [same] = await known();
    if (same) return { status: "queued", event: same, replay: true };
    const limit = await limitOf(db, t.id);
    const [row] = await db
      .insert(routineTriggerEvent)
      .values({
        id: uuidv7(),
        triggerId: t.id,
        ownerUserId: t.ownerUserId,
        eventKey: key,
        excerpt: excerptOf(event),
        payload: limit ? null : (capEvent(event) as never),
        state: limit ? "skipped_limit" : t.condition ? "received" : "waiting",
        reason: limit ? `Skipped: ${LIMIT_TEXT[limit]}.` : "",
        // The database's clock, to the microsecond: the events of a burst keep the order they arrived in.
        receivedAt: sql`clock_timestamp()`,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const [raced] = await known();
      return raced ? { status: "queued", event: raced, replay: true } : { status: "off" };
    }
    if (limit) {
      await prune(t.id).catch(() => {});
      return { status: "limited", limit };
    }
    if (t.condition) later(t, 0);
    later(t, windowMs + 250);
    return { status: "queued", event: row, replay: false };
  }

  /** Polls one claimed trigger, records each new event, and notes where it stopped. Never throws. */
  async function poll(t: Trigger) {
    const poller = pollers?.[t.kind as "gmail" | "home_assistant"];
    if (!poller) return;
    // Paused agents: do not look at all. The cursor stays where it was, so what arrives meanwhile is found after "resume".
    if (await agentsPaused(db, t.ownerUserId)) {
      await db
        .update(routineTrigger)
        .set({
          nextPollAt: new Date(Date.now() + POLL_EVERY_MS[t.kind as keyof typeof POLL_EVERY_MS]),
        })
        .where(eq(routineTrigger.id, t.id));
      return;
    }
    try {
      const res = await poller(t.ownerUserId, t.filter, t.cursor);
      // Events past a run limit are recorded as skipped and said so, instead of starting more runs.
      let skipped = 0;
      let limit: Limit | undefined;
      for (const e of res.events) {
        const got = await accept(t, e.key, e.event);
        if (got.status !== "limited") continue;
        skipped++;
        limit = got.limit;
      }
      await db
        .update(routineTrigger)
        .set({
          cursor: res.cursor as never,
          failures: 0,
          statusReason:
            skipped && limit
              ? `Skipped ${skipped} ${skipped === 1 ? "event" : "events"}: ${LIMIT_TEXT[limit]}.`
              : null,
          nextPollAt: new Date(Date.now() + POLL_EVERY_MS[t.kind as keyof typeof POLL_EVERY_MS]),
        })
        .where(eq(routineTrigger.id, t.id));
    } catch (e) {
      const failures = t.failures + 1;
      const failing = failures >= MAX_FAILURES;
      const reason = why(e).slice(0, 300);
      await db
        .update(routineTrigger)
        .set({
          failures,
          statusReason: reason,
          status: failing ? "failing" : "active",
          // Backs off: 1, 2, 4, 8 minutes. A failing trigger stops until the owner turns it on again.
          nextPollAt: failing ? null : new Date(Date.now() + 60_000 * 2 ** (failures - 1)),
        })
        .where(eq(routineTrigger.id, t.id));
      if (failing) {
        const [r] = await db.select().from(routine).where(eq(routine.id, t.routineId));
        await raiseAttention(db, t.ownerUserId, {
          kind: "trigger_failing",
          subjectId: t.id,
          botId: r?.botId ?? null,
          title: `A trigger of routine "${r?.title ?? "?"}" stopped`,
          detail: reason,
          nextAction: "Fix the connection, then turn the trigger on again.",
          resultLink: `/routines?routine=${t.routineId}`,
          source: "routine",
          sourceKey: `trigger:${t.id}:failing`,
        }).catch(() => {});
      }
    }
  }

  /**
   * Settles every trigger that has an event whose burst window is over, or one that still waits for its check. `now` is when to judge
   * the window from. Returns how many events were settled (started a run, or were skipped).
   */
  async function flushDue(now = new Date()) {
    const due = await db
      .select({ id: routineTriggerEvent.triggerId })
      .from(routineTriggerEvent)
      .where(inArray(routineTriggerEvent.state, [...OPEN_STATES]))
      .groupBy(routineTriggerEvent.triggerId)
      .limit(50);
    let settled = 0;
    for (const { id } of due) settled += await settle(id, now).catch(() => 0);
    return settled;
  }

  return {
    usePollers(p: Pollers | undefined) {
      pollers = p;
    },
    /** How conditions are checked (services.ts), and for a test the burst window and what stands in for the timers. */
    configure(o: { check?: ConditionCheck | undefined; windowMs?: number; schedule?: Schedule }) {
      if ("check" in o) check = o.check;
      if (o.windowMs !== undefined) windowMs = o.windowMs;
      if (o.schedule) schedule = o.schedule;
    },
    flushDue,
    /**
     * Polls the Gmail and Home Assistant triggers that are due. Each is claimed with one atomic update that moves `next_poll_at` forward
     * (a lease), so two workers never poll the same trigger. Triggers of a paused routine are not polled. Then starts the runs of the
     * events whose burst window is over. Runs on the worker tick. Returns how many triggers were polled.
     */
    async tick() {
      let polled = 0;
      const due = pollers
        ? await db
            .select({ id: routineTrigger.id })
            .from(routineTrigger)
            .innerJoin(routine, eq(routine.id, routineTrigger.routineId))
            .where(pollDue(new Date()))
            .orderBy(asc(routineTrigger.nextPollAt))
            .limit(20)
        : [];
      for (const { id } of due) {
        const [claimed] = await db
          .update(routineTrigger)
          .set({ nextPollAt: new Date(Date.now() + LEASE_MS) })
          .where(
            and(
              eq(routineTrigger.id, id),
              eq(routineTrigger.status, "active"),
              lte(routineTrigger.nextPollAt, new Date()),
            ),
          )
          .returning();
        if (!claimed) continue;
        await poll(claimed);
        polled++;
      }
      await flushDue();
      return polled;
    },
    async list(actor: ActiveActor, routineId: string) {
      await ownedRoutine(actor, routineId);
      const rows = await db
        .select()
        .from(routineTrigger)
        .where(eq(routineTrigger.routineId, routineId))
        .orderBy(asc(routineTrigger.createdAt));
      return rows.map(view);
    },
    /** `list`, a page at a time. */
    async listPage(actor: ActiveActor, routineId: string, input: PageInput = {}) {
      const k = keyset(
        [
          { expr: routineTrigger.createdAt, type: "timestamptz" },
          { expr: routineTrigger.id, type: "uuid" },
        ],
        "asc",
        input,
      );
      await ownedRoutine(actor, routineId);
      const page = k.page(
        await db
          .select({ ...getTableColumns(routineTrigger), cursorKey: k.key })
          .from(routineTrigger)
          .where(and(eq(routineTrigger.routineId, routineId), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      return { ...page, items: page.items.map(view) };
    },
    /** The events one trigger received, the newest first, a page at a time: what each was and what became of it. */
    async eventsPage(actor: ActiveActor, routineId: string, id: string, input: PageInput = {}) {
      const k = keyset(
        [
          { expr: routineTriggerEvent.receivedAt, type: "timestamptz" },
          { expr: routineTriggerEvent.id, type: "uuid" },
        ],
        "desc",
        input,
      );
      await ownedTrigger(actor, routineId, id);
      const page = k.page(
        await db
          .select({ ...getTableColumns(routineTriggerEvent), cursorKey: k.key })
          .from(routineTriggerEvent)
          .where(and(eq(routineTriggerEvent.triggerId, id), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      return { ...page, items: page.items.map(eventView) };
    },
    /**
     * Tries a condition on the last TEST_EVENTS events before it is saved, and changes nothing. `triggerId`: a saved trigger of the
     * routine. `trigger`: one not saved yet; its events are those the person's own triggers of the same kind and filter received (a new
     * webhook has none: its address does not exist yet). `no_events`: nothing was received so far, so there is nothing to try it on.
     */
    async test(
      actor: ActiveActor,
      routineId: string,
      input: {
        triggerId?: string | undefined;
        trigger?: TriggerInput | undefined;
        condition: string;
      },
    ): Promise<{ state: "tested" | "no_events"; results: ConditionTestResult[] }> {
      await ownedRoutine(actor, routineId);
      const from = input.triggerId
        ? [(await ownedTrigger(actor, routineId, input.triggerId)).id]
        : !input.trigger || input.trigger.kind === "webhook"
          ? []
          : (
              await db
                .select({ id: routineTrigger.id })
                .from(routineTrigger)
                .where(
                  and(
                    eq(routineTrigger.ownerUserId, actor.userId),
                    eq(routineTrigger.kind, input.trigger.kind),
                    sql`${routineTrigger.filter} = ${JSON.stringify(filterOf(input.trigger))}::jsonb`,
                  ),
                )
            ).map((t) => t.id);
      const events = from.length
        ? await db
            .select()
            .from(routineTriggerEvent)
            .where(inArray(routineTriggerEvent.triggerId, from))
            .orderBy(desc(routineTriggerEvent.receivedAt), desc(routineTriggerEvent.id))
            .limit(TEST_EVENTS)
        : [];
      if (!events.length) return { state: "no_events", results: [] };
      const results = await Promise.all(
        events.map(async (e) => {
          const got = await runCheck(check, actor.userId, input.condition, e.excerpt);
          return {
            eventId: e.id,
            receivedAt: e.receivedAt,
            excerpt: e.excerpt.slice(0, SHOWN_EXCERPT),
            check: got.verdict === "unchecked" ? ("failed" as const) : got.verdict,
            // A check that fails lets a real event through, so the test says the same.
            outcome: got.verdict === "no_match" ? ("skip" as const) : ("start" as const),
            reason: got.reason,
          };
        }),
      );
      return { state: "tested", results };
    },
    /** `secret` is returned only here (a webhook), and again by `rotate`. */
    async create(actor: ActiveActor, routineId: string, input: TriggerInput) {
      await ownedRoutine(actor, routineId);
      const [{ n } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(routineTrigger)
        .where(eq(routineTrigger.routineId, routineId));
      if (n >= MAX_TRIGGERS) throw new TriggerError("LIMIT");
      const secret = input.kind === "webhook" ? newSecret() : undefined;
      const filter = filterOf(input);
      // A first poll proves the plugin is connected and the query or entity is valid, and sets the cursor, so nothing old fires.
      let cursor: unknown = null;
      const poller =
        input.kind === "webhook" || input.kind === "event" ? undefined : pollers?.[input.kind];
      if (poller)
        try {
          cursor = (await poller(actor.userId, filter, null)).cursor;
        } catch (e) {
          throw new TriggerError("UNAVAILABLE", why(e));
        }
      const [row] = await db
        .insert(routineTrigger)
        .values({
          id: uuidv7(),
          routineId,
          ownerUserId: actor.userId,
          kind: input.kind,
          secretHash: secret ? hash(secret).toString("hex") : null,
          filter,
          cursor: cursor as never,
          condition: input.condition?.trim() ?? "",
          // Pollers pick the trigger up on their next tick.
          nextPollAt: input.kind === "webhook" || input.kind === "event" ? null : new Date(),
        })
        .returning();
      return { trigger: view(row!), ...(secret ? { secret } : {}) };
    },
    async setStatus(
      actor: ActiveActor,
      routineId: string,
      id: string,
      status: "active" | "paused",
    ) {
      await ownedTrigger(actor, routineId, id);
      const [row] = await db
        .update(routineTrigger)
        .set({
          status,
          statusReason: null,
          failures: 0,
          // A trigger turned on again starts polling at once.
          nextPollAt: status === "active" ? new Date() : null,
        })
        .where(eq(routineTrigger.id, id))
        .returning();
      return view(row!);
    },
    /** Sets the condition, or clears it with an empty text. Events that already wait keep the answer they got. */
    async setCondition(actor: ActiveActor, routineId: string, id: string, condition: string) {
      await ownedTrigger(actor, routineId, id);
      const [row] = await db
        .update(routineTrigger)
        .set({ condition: condition.trim() })
        .where(eq(routineTrigger.id, id))
        .returning();
      return view(row!);
    },
    /**
     * Something happened in the app: every active event trigger of the person that listens for it records it. The same event told twice
     * is recorded once (the key is the event), a routine is never started by what one of its own runs made, and the run limits of a
     * trigger hold here as they do for a webhook. Returns how many triggers took it as a new event.
     */
    async onAppEvent(event: AppEvent) {
      if (!(APP_EVENTS as readonly string[]).includes(event.name)) return 0;
      const triggers = await tenant.run(event.workspaceId, () =>
        db
          .select()
          .from(routineTrigger)
          .where(
            and(
              eq(routineTrigger.ownerUserId, event.ownerUserId),
              eq(routineTrigger.kind, "event"),
              eq(routineTrigger.status, "active"),
              sql`${routineTrigger.filter}->>'event' = ${event.name}`,
            ),
          ),
      );
      // A bot that did it inside a routine's run: that routine made the change itself and is not started by it.
      const fromRoutine =
        event.routineId ??
        (event.conversationId
          ? (
              await tenant.run(event.workspaceId, () =>
                db
                  .select({ routineId: routineRun.routineId })
                  .from(routineRun)
                  .where(
                    and(
                      eq(routineRun.conversationId, event.conversationId!),
                      eq(routineRun.status, "running"),
                    ),
                  )
                  .limit(1),
              )
            )[0]?.routineId
          : undefined);
      let taken = 0;
      for (const t of triggers) {
        if (t.routineId === fromRoutine) continue;
        const wanted = (t.filter as { botId?: string }).botId;
        if (wanted && wanted !== event.botId) continue;
        const got = await tenant.run(event.workspaceId, async () =>
          (await agentsPaused(db, t.ownerUserId))
            ? undefined
            : accept(t, `${event.name}:${event.subjectId}`, { event: event.name, ...event.data }),
        );
        if (got?.status === "queued" && !got.replay) taken++;
      }
      return taken;
    },
    /** A new secret; the old one stops working at once. */
    async rotate(actor: ActiveActor, routineId: string, id: string) {
      const t = await ownedTrigger(actor, routineId, id);
      if (t.kind !== "webhook") throw new AccessError("NOT_FOUND");
      const secret = newSecret();
      await db
        .update(routineTrigger)
        .set({ secretHash: hash(secret).toString("hex") })
        .where(eq(routineTrigger.id, id));
      return { trigger: view(t), secret };
    },
    async remove(actor: ActiveActor, routineId: string, id: string) {
      await ownedTrigger(actor, routineId, id);
      // Past runs keep their rows: `trigger_id` goes null. The events it received go with it.
      await db.delete(routineTrigger).where(eq(routineTrigger.id, id));
    },
    /**
     * A webhook call. `invalid`: no such trigger, not a webhook, or the secret is wrong (all the same to the caller). `limited`: the
     * trigger is past MAX_RUNS_PER_HOUR or MAX_RUNS_PER_DAY; the event is recorded as skipped and starts nothing. `off`: the secret is
     * right but the routine is paused. `ok`: the event is recorded and starts a run when its burst window is over (`runId` is set once it
     * has). A repeated `key` returns the same event.
     */
    async receive(triggerId: string, secret: string, key: string | null, body: unknown) {
      // A call from outside names no workspace: the trigger is found across them, and only once its secret is proven does the call work
      // in the trigger's own.
      const [t] = await tenant.scan(() =>
        db.select().from(routineTrigger).where(eq(routineTrigger.id, triggerId)),
      );
      const expected =
        t?.kind === "webhook" && t.secretHash ? Buffer.from(t.secretHash, "hex") : null;
      const given = hash(secret);
      // Compared as fixed-size digests; an unknown trigger still pays for one comparison.
      const ok =
        timingSafeEqual(expected ?? Buffer.alloc(given.length), given) && expected !== null;
      if (!t || !ok || t.status !== "active") return { status: "invalid" as const };
      tenant.claim(t.workspaceId);
      if (await agentsPaused(db, t.ownerUserId)) return { status: "paused" as const };
      const got = await accept(t, key ?? uuidv7(), body);
      if (got.status !== "queued") return got;
      return {
        status: "ok" as const,
        eventId: got.event.id,
        runId: got.event.runId,
        state: got.event.state,
        replay: got.replay,
      };
    },
  };
}
export type RoutineTriggers = ReturnType<typeof createRoutineTriggers>;

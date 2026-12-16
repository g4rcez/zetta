/**
 * Daily saved copies of each bot's computer, and putting one back (docs/decisions/computer-copies.md). The copies live on disk
 * (store.ts): one series per bot for its browser profile, and one per person for the working folder their code bots share. This file decides who may see and restore them, writes the audit trail, runs the daily pass and answers a bot's
 * `zetta:computer_copies` block.
 *
 * Who: the bot's owner (it is their computer) or an administrator of the bot's workspace. Anyone else who can see the bot gets
 * ACCESS_DENIED; anyone who cannot gets NOT_FOUND. A bot only lists the copies, and asks to restore one with a card the person approves:
 * never from a routine, a goal loop, a room or a hand-off between bots.
 */
import type { Database } from "@zetta/db";
import { tenant } from "@zetta/db";
import { and, asc, eq, ne, or } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { workspaceMember } from "@zetta/db/schema/workspaces";
import { AccessError, type ActiveActor } from "../identity/access";
import { canSeeBot } from "../chat/bot-visibility";
import { audit } from "../features/audit";
import { readSetting, type SettingsReader } from "../settings/service";
import { some } from "../../ticker/some";
import { pageArray } from "../pagination";
import { safeId, restoreLocks } from "./gate";
import {
  createCopyStore,
  holds,
  type BrowserPort,
  type ComputerTarget,
  type CopyEntry,
  type CopyEvent,
  type RestorePick,
  type Series,
} from "./store";

type BotRow = Pick<
  typeof bot.$inferSelect,
  "id" | "ownerUserId" | "visibility" | "archived" | "codeAccess" | "workspaceId" | "name"
>;

/** Which bots have a computer to copy: the ticker asks this before the daily pass (ticker/units.ts). */
const hasComputer = () =>
  and(eq(bot.archived, false), or(ne(bot.computerMode, "off"), eq(bot.codeAccess, true)));
export const computerCopiesWork = () => some(bot, hasComputer());

/** What the bot's page shows of one copy. Never a path, never the content. */
const copyView = (c: CopyEntry, series: Series) => ({
  id: c.id,
  series,
  at: c.at,
  kind: c.kind,
  bytes: c.bytes,
  files: c.files,
  profile: c.profile,
});

/** `2026-12-12 03:00 UTC`: how a card and a bot name the day a copy goes back to. */
export const copyDay = (at: string) => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
const megabytes = (bytes: number) => `${Math.max(0.1, Math.round(bytes / 1e5) / 10)} MB`;

export type BotCallArgs =
  | { action: "list" }
  | { action: "restore"; sign_ins?: string | undefined; files?: string | undefined };
export type BotCallContext = {
  /** The person approved the card that holds this call. */
  approved: boolean;
  /** The person typed the request in a chat with this bot (not a routine, a loop, a room, outside people or another bot). */
  asked: boolean;
  /** The scope the card was made in: a card made in a loop or a room never restores, even approved. */
  heldIn?: { loopId?: string | undefined; discussionId?: string | undefined };
};
export type BotCallResult = {
  /** What the bot reads back. */
  result: string;
  /** A card to show: the call waits on it. */
  card?: { title: string; note: string; diff: { field: string; from: null; to: string }[] };
};

export function createComputerCopyService(o: {
  db: Database;
  root: string;
  browser: BrowserPort;
  settings?: SettingsReader;
  /** The bot's working folder when it has code access: the owner's code folder (chat/harness.ts `codeDir`). */
  codeDir: (userId: string) => string;
  /** The browser root of the computer service: profiles live in `<root>/profiles/<person>/<profile>`. */
  browserRoot: string;
}) {
  const { db } = o;
  const store = createCopyStore({
    root: o.root,
    browser: o.browser,
    onEvent: (e: CopyEvent) => trail(e),
  });

  async function trail(e: CopyEvent) {
    const owner = e.target.ownerUserId;
    const botId = e.target.botId;
    const shared = "series" in e && e.series === "shared" ? "shared_" : "";
    if (e.type === "saved")
      await audit(db, owner, {
        kind: "browser_action",
        outcome: "ok",
        // The daily copy of the shared folder is the person's, not one bot's.
        botId: shared && e.copy.kind === "daily" ? null : botId,
        subjectId: e.copy.id,
        detail:
          e.copy.kind === "daily"
            ? `computer_copy:${shared}save`
            : shared
              ? "computer_copy:shared_before_restore"
              : "computer_copy:save_before_restore",
      });
    else if (e.type === "skipped")
      await audit(db, owner, {
        kind: "browser_action",
        outcome: e.skip.reason === "over_cap" || e.skip.reason === "failed" ? "failed" : "busy",
        botId: shared && e.skip.kind === "daily" ? null : botId,
        detail: `computer_copy:${shared}skip_${e.skip.reason}`,
      });
    else {
      const source = e.record.files ?? e.record.profile;
      const reason =
        e.record.reason === "safety_copy_skipped" ? "no_safety" : (e.record.reason ?? "failed");
      await audit(db, owner, {
        kind: "browser_action",
        outcome: e.type === "restored" ? "ok" : "failed",
        botId,
        subjectId: source?.copyId ?? null,
        detail:
          e.type === "restored"
            ? `computer_copy:restored${e.record.files ? "_shared" : ""}`
            : `computer_copy:restore_${reason}`,
      });
    }
  }

  const targetOf = (b: Pick<BotRow, "id" | "ownerUserId" | "codeAccess">): ComputerTarget => {
    const profileName = `b-${b.id}`;
    return {
      ownerUserId: b.ownerUserId,
      botId: b.id,
      filesDir: b.codeAccess ? o.codeDir(b.ownerUserId) : undefined,
      profileDir: `${o.browserRoot}/profiles/${safeId(b.ownerUserId)}/${profileName}`,
      profileName,
    };
  };
  const cap = () => readSetting(o.settings, "computerCopiesQuota");

  /** The bot, when this person may see and restore its computer's copies. */
  async function allowed(actor: ActiveActor, botId: string): Promise<BotRow> {
    const [row] = await db
      .select({
        id: bot.id,
        ownerUserId: bot.ownerUserId,
        visibility: bot.visibility,
        archived: bot.archived,
        codeAccess: bot.codeAccess,
        workspaceId: bot.workspaceId,
        name: bot.name,
      })
      .from(bot)
      .where(eq(bot.id, botId));
    if (!row || row.archived) throw new AccessError("NOT_FOUND");
    if (row.ownerUserId === actor.userId) return row;
    if (actor.isAdmin && (!actor.workspaceId || row.workspaceId === actor.workspaceId)) return row;
    if (await canSeeBot(db, actor.userId, row)) throw new AccessError("ACCESS_DENIED");
    throw new AccessError("NOT_FOUND");
  }

  /**
   * The other bots that use the same working folder. The folder is the person's, across their workspaces: the person themselves reads
   * every name; an administrator of one workspace reads that workspace's names and only the number of the others.
   */
  async function sharersOf(actor: ActiveActor, row: BotRow) {
    const places = await db
      .select({ workspaceId: workspaceMember.workspaceId })
      .from(workspaceMember)
      .where(
        and(eq(workspaceMember.userId, row.ownerUserId), eq(workspaceMember.status, "active")),
      );
    const others = () =>
      db
        .select({ name: bot.name })
        .from(bot)
        .where(
          and(
            eq(bot.ownerUserId, row.ownerUserId),
            eq(bot.codeAccess, true),
            eq(bot.archived, false),
            ne(bot.id, row.id),
          ),
        )
        .orderBy(asc(bot.name));
    const names: string[] = [];
    let elsewhere = 0;
    for (const id of new Set([row.workspaceId, ...places.map((p) => p.workspaceId)])) {
      const found = id ? await tenant.run(id, others) : await others();
      if (id === row.workspaceId || actor.userId === row.ownerUserId)
        names.push(...found.map((b) => b.name));
      else elsewhere += found.length;
    }
    return { names, elsewhere };
  }

  /** Both series a bot sees: its own, and the shared folder's when it has code access. */
  async function copiesOf(row: BotRow) {
    const t = targetOf(row);
    const own = await store.list(t);
    const shared = row.codeAccess ? await store.list(t, "shared") : undefined;
    return { t, own, shared };
  }

  async function list(actor: ActiveActor, botId: string) {
    const row = await allowed(actor, botId);
    const { t, own, shared } = await copiesOf(row);
    const restoring = (await restoreLocks(o.root, t.ownerUserId)).some((l) =>
      l.part === "files" ? row.codeAccess : l.botId === row.id,
    );
    /** The newest skip after the newest copy of a series: why the last copy is missing. */
    const skipOf = (m: typeof own | undefined) =>
      m?.skips.find((s) => s.at > (m.copies[0]?.at ?? "")) ?? null;
    const items = [
      ...own.copies.map((c) => copyView(c, "bot")),
      ...(shared?.copies.map((c) => copyView(c, "shared")) ?? []),
    ].toSorted((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    const sharers = row.codeAccess
      ? await sharersOf(actor, row)
      : { names: [] as string[], elsewhere: 0 };
    return {
      ...pageArray(items, { limit: 100 }),
      restoring: restoring ? ("yes" as const) : ("no" as const),
      lastRestore: own.lastRestore ?? null,
      lastSkip: skipOf(own),
      lastSharedSkip: skipOf(shared),
      filesAccess: row.codeAccess ? ("on" as const) : ("off" as const),
      /** Only the folder's owner restores the shared files; an administrator sees them but restores the sign-ins only. */
      filesRestore: actor.userId === row.ownerUserId ? ("yes" as const) : ("no" as const),
      sharedWith: sharers.names,
      sharedElsewhere: sharers.elsewhere,
      cap: await cap(),
    };
  }

  /** Starts a restore of the picked parts: the work goes on in the background, and the runs it concerns wait for it (gate.ts). */
  async function restore(actor: ActiveActor, botId: string, pick: RestorePick) {
    const row = await allowed(actor, botId);
    const t = targetOf(row);
    const subjectId = pick.files ?? pick.profile ?? null;
    // The working folder is the person's, across their workspaces: only they roll it back. An administrator restores sign-ins only.
    if (pick.files && actor.userId !== row.ownerUserId) {
      await audit(db, actor.userId, {
        kind: "browser_action",
        outcome: "denied",
        botId: row.id,
        subjectId,
        detail: "computer_copy:restore_files_owner_only",
      });
      throw new AccessError("ACCESS_DENIED");
    }
    try {
      const { sources, done } = await store.restore(t, pick, await cap());
      await audit(db, actor.userId, {
        kind: "browser_action",
        outcome: "ok",
        botId: row.id,
        subjectId,
        detail: `computer_copy:restore_start${pick.files ? "_shared" : ""}`,
      });
      void done.catch(() => undefined);
      return { copies: sources.map((s) => ({ ...copyView(s.copy, s.kept), part: s.part })), done };
    } catch (e) {
      await audit(db, actor.userId, {
        kind: "browser_action",
        outcome: (e as Error).message === "NOT_FOUND" ? "failed" : "busy",
        botId: row.id,
        subjectId,
        detail: "computer_copy:restore_refused",
      });
      throw e;
    }
  }

  return {
    store,
    targetOf,
    list,
    restore,
    /**
     * The daily pass, in the workspace the ticker runs it in: one copy of each bot's browser profile and one of each person's shared
     * folder, when the last is a day old.
     */
    async tick() {
      const rows = await db
        .select({ id: bot.id, ownerUserId: bot.ownerUserId, codeAccess: bot.codeAccess })
        .from(bot)
        .where(hasComputer());
      const limit = await cap();
      const folders = new Set<string>();
      for (const r of rows) {
        const t = targetOf(r);
        await store.saveDaily(t, "bot", limit).catch(() => undefined);
        if (!t.filesDir || folders.has(r.ownerUserId)) continue;
        folders.add(r.ownerUserId);
        await store.saveDaily(t, "shared", limit).catch(() => undefined);
      }
    },
    /** A bot's `zetta:computer_copies` block. Lists answer at once; a restore is a card first, and runs only once a person approved it. */
    async botCall(
      actor: ActiveActor,
      who: { id: string; name: string },
      args: BotCallArgs,
      ctx: BotCallContext,
    ): Promise<BotCallResult> {
      let row: BotRow;
      try {
        row = await allowed(actor, who.id);
      } catch {
        await audit(db, actor.userId, {
          kind: "browser_action",
          outcome: "denied",
          botId: who.id,
          detail: `computer_copy:bot_${args.action}`,
        });
        return {
          result: `computer_copies: only the person who owns ${who.name}, or an administrator, can see or restore its saved copies. Nothing changed.`,
        };
      }
      const { own, shared } = await copiesOf(row);
      /** The copies a part can come from: the sign-ins from the bot's series, the files from the shared one or an older copy of the bot. */
      const signIns = own.copies.filter((c) => holds(c, "profile"));
      const files = shared
        ? [...shared.copies, ...own.copies]
            .filter((c) => holds(c, "files"))
            .toSorted((a, b) => b.at.localeCompare(a.at))
        : [];
      const sharers = row.codeAccess
        ? await sharersOf(actor, row)
        : { names: [] as string[], elsewhere: 0 };
      const others = [
        ...sharers.names,
        ...(sharers.elsewhere ? [`${sharers.elsewhere} bot(s) in other workspaces`] : []),
      ].join(", ");
      if (args.action === "list") {
        if (!signIns.length && !files.length)
          return {
            result:
              "computer_copies: there are no saved copies of your computer yet. A copy is saved once a day.",
          };
        const lines = (copies: CopyEntry[]) =>
          copies.length
            ? copies
                .map(
                  (c) =>
                    `- ${c.id}: ${copyDay(c.at)} (${c.kind === "daily" ? "daily" : "saved before a restore"}, ${megabytes(c.bytes)})`,
                )
                .join("\n")
            : "- none yet";
        return {
          result: [
            "computer_copies: saved copies, newest first.",
            `Browser sign-ins ("sign_ins", only yours):\n${lines(signIns)}`,
            ...(row.codeAccess
              ? [
                  `Shared working folder ("files", ${others ? `also used by ${others}` : "no other bot uses it"}):\n${lines(files)}`,
                ]
              : []),
            'To put back, send {"action":"restore","sign_ins":"<id>","files":"<id>"} with only what the person asked for: they approve it on a card.',
          ].join("\n"),
        };
      }
      const refuse = async (result: string) => {
        await audit(db, actor.userId, {
          kind: "browser_action",
          outcome: "denied",
          botId: who.id,
          subjectId: args.files ?? args.sign_ins ?? null,
          detail: "computer_copy:bot_restore",
        });
        return { result };
      };
      if (ctx.heldIn?.loopId || ctx.heldIn?.discussionId || (!ctx.approved && !ctx.asked))
        return refuse(
          "computer_copies: a restore is only asked in a chat where the person asked for it, never from a routine, a goal loop, a room or another bot. Nothing changed; tell the person they can restore a copy on your page or ask you here.",
        );
      const profileCopy = signIns.find((c) => c.id === args.sign_ins);
      const filesCopy = files.find((c) => c.id === args.files);
      if (
        (!args.sign_ins && !args.files) ||
        (args.sign_ins && !profileCopy) ||
        (args.files && !filesCopy)
      )
        return refuse(
          'computer_copies: there is no saved copy with that id for that part. Send {"action":"list"} for the copies there are.',
        );
      const days = [profileCopy, filesCopy].flatMap((c) => (c ? [copyDay(c.at)] : []));
      const what = [
        ...(profileCopy ? [`${who.name}'s browser sign-ins (${copyDay(profileCopy.at)})`] : []),
        ...(filesCopy ? [`the shared working folder (${copyDay(filesCopy.at)})`] : []),
      ].join(" and ");
      const affects = filesCopy && others ? ` This also changes the files of ${others}.` : "";
      if (!ctx.approved) {
        return {
          result: `computer_copies: waiting for the person to approve putting back ${what} on a card.${affects} Nothing has changed yet; do not send it again.`,
          card: {
            title: new Set(days).size === 1 ? `Restore to ${days[0]}` : "Restore from saved copies",
            note: `🗄 ${who.name} asks to put back ${what}.${affects} It waits for your approval.`,
            diff: [
              { field: "computer", from: null, to: `Put back ${what}` },
              {
                field: "what changes",
                from: null,
                to: [
                  ...(profileCopy ? [`The browser sign-ins of ${who.name} go back.`] : []),
                  ...(filesCopy
                    ? ["Every file in the shared working folder goes back."]
                    : ["The working folder is not touched."]),
                  ...(profileCopy ? [] : ["The browser sign-ins are not touched."]),
                  "The current state is saved first as another copy, and the bots concerned wait until the restore is done.",
                ].join(" "),
              },
              ...(filesCopy
                ? [
                    {
                      field: "other bots affected",
                      from: null,
                      to: others || "No other bot uses this folder.",
                    },
                  ]
                : []),
            ],
          },
        };
      }
      try {
        await restore(actor, who.id, { profile: args.sign_ins, files: args.files });
      } catch (e) {
        return {
          result:
            (e as Error).message === "RUNNING"
              ? "computer_copies: not restored, a bot that uses it is still working. Try again when the current run ends."
              : (e as Error).message === "NOT_FOUND"
                ? "computer_copies: not restored, that saved copy is not there any more."
                : "computer_copies: not restored, another restore is running.",
        };
      }
      return {
        result: `computer_copies: putting back ${what}.${affects} The next runs concerned wait until it is done.`,
      };
    },
  };
}
export type ComputerCopyService = ReturnType<typeof createComputerCopyService>;

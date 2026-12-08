import type { Database } from "@zetta/db";
import { and, eq, isNull } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { device, deviceBot, botPlacement } from "@zetta/db/schema/devices";
import { events } from "../events/bus";
import { topics } from "@zetta/core/live-topics";
import { audit } from "../features/audit";
import { ComputerError } from "../computer/service";
import type { ActiveActor } from "../identity/access";

/** Where a bot runs, as the person sees it. */
export type PlacementView = {
  placement: "server" | "computer";
  /** The computer, while there is one (null when the bot runs on the server, or when its computer was removed). */
  deviceId: string | null;
  deviceName: string | null;
};

/** What the turn runner needs to know about a bot: the computer it runs on, if any. `deviceId` null means its computer is gone. */
export type BotPlace = { deviceId: string | null; deviceName: string };

/**
 * Which computer runs a bot's engine. Only the bot's owner chooses, only for a Claude Code bot, and only among their own computers that
 * the bot is already shared with (the sharing of Studio > Computers stays the one place that decides which bots may use a computer).
 * No row: the bot runs on the server, as before.
 */
export function createPlacements(db: Database) {
  const view = async (botId: string): Promise<PlacementView> => {
    const [row] = await db
      .select({ deviceId: botPlacement.deviceId, name: device.name })
      .from(botPlacement)
      .leftJoin(device, eq(device.id, botPlacement.deviceId))
      .where(eq(botPlacement.botId, botId));
    if (!row) return { placement: "server", deviceId: null, deviceName: null };
    return { placement: "computer", deviceId: row.deviceId, deviceName: row.name ?? null };
  };
  const ownedBot = async (a: ActiveActor, botId: string) => {
    const [row] = await db
      .select({ id: bot.id, harness: bot.harness, owner: bot.ownerUserId })
      .from(bot)
      .where(eq(bot.id, botId));
    // Somebody else's bot does not exist for this person.
    if (!row || row.owner !== a.userId) throw new ComputerError("NOT_FOUND");
    return row;
  };

  return {
    async get(a: ActiveActor, botId: string): Promise<PlacementView> {
      await ownedBot(a, botId);
      return view(botId);
    },
    /** Puts the bot on one of the person's computers, or (with `null`) back on the server. */
    async set(a: ActiveActor, botId: string, deviceId: string | null): Promise<PlacementView> {
      const b = await ownedBot(a, botId);
      if (deviceId === null) {
        await db.delete(botPlacement).where(eq(botPlacement.botId, botId));
      } else {
        // Only Claude Code takes the stdin/stdout path to a computer for now.
        if (b.harness !== "claude-code") throw new ComputerError("UNSUPPORTED");
        const [row] = await db
          .select({ id: device.id })
          .from(device)
          .innerJoin(deviceBot, and(eq(deviceBot.deviceId, device.id), eq(deviceBot.botId, botId)))
          .where(
            and(
              eq(device.id, deviceId),
              eq(device.ownerUserId, a.userId),
              isNull(device.revokedAt),
            ),
          );
        // Not yours, revoked, or not shared with this bot: all look the same from here.
        if (!row) throw new ComputerError("NOT_FOUND");
        await db
          .insert(botPlacement)
          .values({ botId, deviceId, ownerUserId: a.userId })
          .onConflictDoUpdate({ target: botPlacement.botId, set: { deviceId } });
      }
      await audit(db, a.userId, {
        kind: "connection",
        outcome: "ok",
        subjectId: botId,
        detail: deviceId === null ? "placement:server" : "placement:computer",
      });
      events.publish([a.userId], topics.devices);
      return view(botId);
    },
    /** Where the turn of this bot runs: `undefined` is the server. Read on every turn, so a change applies to the next one. */
    async placeOf(botId: string): Promise<BotPlace | undefined> {
      const v = await view(botId);
      if (v.placement === "server") return undefined;
      if (v.deviceId === null) return { deviceId: null, deviceName: "" };
      // A computer the bot is no longer shared with, or that was revoked, is as good as gone: the bot does not run there.
      const [ok] = await db
        .select({ id: device.id })
        .from(device)
        .innerJoin(deviceBot, and(eq(deviceBot.deviceId, device.id), eq(deviceBot.botId, botId)))
        .where(and(eq(device.id, v.deviceId), isNull(device.revokedAt)));
      return { deviceId: ok ? v.deviceId : null, deviceName: v.deviceName ?? "" };
    },
  };
}
export type Placements = ReturnType<typeof createPlacements>;

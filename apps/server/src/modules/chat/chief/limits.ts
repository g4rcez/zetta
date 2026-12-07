import { limitTone, type LimitsReport } from "@zetta/core/account-limits";
import type { ChiefArgs } from "./schemas";
import type { ChiefCtx, Outcome } from "./types";

/** What the report says, in the few words a model needs: one line per account with its windows, then the bots that have none. */
export function limitsText(report: LimitsReport): string {
  return JSON.stringify({
    accounts: report.accounts.map((a) => ({
      account: a.label,
      vendor: a.vendor,
      engine: a.engine,
      owner: a.owner,
      state: a.limits.state,
      plan: a.limits.plan,
      readAt: a.limits.checkedAt,
      windows: a.limits.windows.map((w) => ({
        window: w.id,
        ...(w.meter === "unlimited"
          ? { unlimited: true }
          : {
              usedPercent: w.usedPercent,
              level: limitTone(w.usedPercent) === "primary" ? "ok" : limitTone(w.usedPercent),
              ...(w.used !== undefined ? { used: w.used, of: w.total } : {}),
            }),
        resetsAt: w.resetsAt,
      })),
      bots: a.bots.map((b) => b.name),
    })),
    botsWithNoLimits: report.unmetered.map((b) => ({
      bot: b.name,
      engine: b.engine,
      why: b.reason,
    })),
  });
}

/**
 * The limits of the accounts the bots run on, for every bot the person sees. A read: it answers at once, changes nothing, and holds no
 * secret (the report carries percentages and times only).
 */
export async function runLimits(ctx: ChiefCtx, _a: ChiefArgs<"limits">): Promise<Outcome> {
  if (!ctx.deps.limits) return { error: "limits are not available on this server." };
  const bots = await ctx.deps.chat.listBots(ctx.actor);
  return { read: `limits.list:\n${limitsText(await ctx.deps.limits.forBots(ctx.actor, bots))}` };
}

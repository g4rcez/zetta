// "What can my bots still run on?": every bot a person sees, the account each would run on for them, and that account's limits. The one
// answer behind the Chief's `zetta:limits` block and the MCP tool `get_account_limits`, so both say the same thing.
import { accountVendor, type LimitsReport } from "@zetta/core/account-limits";
import type { ActiveActor } from "../identity/access";
import type { AccountLimitsReader } from "./limits";
import type { EngineAccounts } from "./service";

/** The bots a report is about: what `chat.listBots` returns, of which only the id and the name are used. */
export type ReportBot = { id: string; name: string };

export function createLimitsReport(deps: {
  accounts: EngineAccounts;
  limits: AccountLimitsReader;
}) {
  return {
    /** `fresh` reads every account from its vendor again instead of taking a reading under two minutes old. */
    async forBots(
      actor: ActiveActor,
      bots: readonly ReportBot[],
      fresh = false,
    ): Promise<LimitsReport> {
      const { accounts, unmetered } = await deps.accounts.limitTargetsForBots(actor, [...bots]);
      const read = await deps.limits.forTargets(
        accounts.map((a) => a.target),
        fresh,
      );
      return {
        accounts: accounts.map((a, i) => ({
          id: a.account.id,
          label: a.account.label,
          engine: a.account.engine,
          vendor: accountVendor(a.account),
          kind: a.account.kind,
          owner:
            a.account.use === "workspace" || a.account.use === "workspace_extra"
              ? "workspace"
              : "own",
          limits: read[i]!,
          bots: a.bots,
        })),
        unmetered,
      };
    },
  };
}
export type LimitsReporter = ReturnType<typeof createLimitsReport>;

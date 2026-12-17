import { BUDGET_ON_LIMIT } from "@zetta/db/schema/budgets";
import { Elysia } from "elysia";
import { z } from "zod";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { BudgetError, MAX_BUDGET_USD, type Budgets } from "./service";

export type BudgetServices = {
  access: ReturnType<typeof createIdentityAccess>;
  budgets: Budgets;
};

const body = z.strictObject({
  monthlyLimitUsd: z.number().min(0.01).max(MAX_BUDGET_USD),
  warnAtPercent: z.number().int().min(1).max(100).optional(),
  onLimit: z.enum(BUDGET_ON_LIMIT).optional(),
});

/** A bot's monthly budget: its owner, or an administrator of the workspace, reads and changes it. */
export function createBudgetRoutes(
  { access, budgets }: BudgetServices,
  trustedOrigins: readonly string[],
) {
  const mapError = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof BudgetError) return fail(e.code === "NOT_SET" ? 404 : 400, e.code, e.message);
    if (e instanceof z.ZodError)
      return fail(
        400,
        "INVALID_REQUEST",
        e.issues[0]?.message ?? "Check the details and try again.",
      );
    console.error(`budget: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  const id = (c: { params: Record<string, string> }) => z.string().uuid().parse(c.params.id);
  return new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/bots/:id/budget",
      g(async (c) => ({ budget: await budgets.get(c.actor, id(c)) })),
    )
    .put(
      "/bots/:id/budget",
      g(async (c) => ({ budget: await budgets.set(c.actor, id(c), body.parse(c.body)) })),
    )
    .delete(
      "/bots/:id/budget",
      g(async (c) => ({ budget: await budgets.clear(c.actor, id(c)) })),
    );
}

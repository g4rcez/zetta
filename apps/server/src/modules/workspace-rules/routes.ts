import { Elysia } from "elysia";
import { z } from "zod";
import {
  RULE_FACT_NAMES,
  RULE_LIMITS,
  RULE_STATES,
  UNKNOWN,
  isRuleFact,
} from "@zetta/core/workspace-rules";
import type { ActionFacts } from "@zetta/core/workspace-rules";

import { AccessError, type createIdentityAccess } from "../identity/access";
import { accessFail, fail, out, rejectUntrustedOrigin } from "../http-response";
import { pageQuery } from "../pagination";
import { currentReach } from "../server-reach";
import { WorkspaceRuleError, type WorkspaceRules } from "./store";

export type WorkspaceRuleServices = {
  access: ReturnType<typeof createIdentityAccess>;
  rules: WorkspaceRules;
};

const idParam = z.string().uuid();
const factValue = z.union([
  z.string().trim().min(1).max(2000),
  z.array(z.string().trim().min(1).max(2000)).min(1).max(RULE_LIMITS.inValues),
]);
const whatIfInput = z.strictObject({
  /** The facts of the action the administrator describes. A fact left out does not apply to it. */
  facts: z.record(z.string().refine(isRuleFact, "unknown fact"), factValue),
  /** Facts the action has but whose value the server would not see (a click on an unknown page). */
  unknown: z
    .array(z.enum(RULE_FACT_NAMES as [string, ...string[]]))
    .max(12)
    .default([]),
  /** The rule being edited, checked before it is saved. */
  draft: z.unknown().optional(),
  /** The stored rule the draft replaces; without a draft, that rule is left out. */
  draftId: idParam.optional(),
});

/** Workspace rules, for administrators only: list, add, change, switch on or off, delete, and try an action against them (What if). */
export function createWorkspaceRuleRoutes(
  { access, rules }: WorkspaceRuleServices,
  trustedOrigins: readonly string[],
) {
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof WorkspaceRuleError)
      return e.code === "NOT_FOUND"
        ? fail(404, "NOT_FOUND", e.message)
        : e.code === "FORBIDDEN"
          ? fail(403, "ACCESS_DENIED", e.message)
          : fail(400, "INVALID_RULE", e.message, { problems: e.problems });
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const admin = async (headers: Headers) => {
    const actor = await access.requireActive(headers);
    if (!actor.isAdmin) throw new AccessError("ACCESS_DENIED");
    return actor;
  };
  const write = async <T>(
    request: Request,
    work: (actor: Awaited<ReturnType<typeof admin>>) => Promise<T>,
  ) => {
    try {
      const denied = rejectUntrustedOrigin(request, trustedOrigins);
      if (denied) return denied;
      return out(await work(await admin(request.headers)));
    } catch (e) {
      return mapError(e);
    }
  };
  return (
    new Elysia({ prefix: "/api/workspace-rules", normalize: false })
      .get("/", async ({ request, query }) => {
        try {
          const actor = await admin(request.headers);
          return out(await rules.list(actor, pageQuery.parse(query)));
        } catch (e) {
          return mapError(e);
        }
      })
      // Whether this server's bot runs can be held to a rule at all: the Rules page says so when they cannot (server-reach.ts).
      .get("/reach", async ({ request }) => {
        try {
          await admin(request.headers);
          return out({ problem: currentReach().problem ?? null });
        } catch (e) {
          return mapError(e);
        }
      })
      .post("/", ({ request, body }) => write(request, (actor) => rules.create(actor, body)))
      .put("/:id", ({ request, params, body }) =>
        write(request, (actor) => rules.update(actor, idParam.parse(params.id), body)),
      )
      .post("/:id/state", ({ request, params, body }) =>
        write(request, (actor) =>
          rules.setState(
            actor,
            idParam.parse(params.id),
            z.strictObject({ state: z.enum(RULE_STATES) }).parse(body).state,
          ),
        ),
      )
      .delete("/:id", ({ request, params }) =>
        write(request, (actor) => rules.remove(actor, idParam.parse(params.id))),
      )
      .post("/what-if", ({ request, body }) =>
        write(request, async (actor) => {
          const input = whatIfInput.parse(body);
          const facts: ActionFacts = { ...input.facts };
          for (const f of input.unknown) if (isRuleFact(f)) facts[f] = UNKNOWN;
          return rules.whatIf(actor, facts, input.draft, input.draftId);
        }),
      )
  );
}

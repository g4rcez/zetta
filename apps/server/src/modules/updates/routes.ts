import { createHash, timingSafeEqual } from "node:crypto";
import { Elysia } from "elysia";
import { z } from "zod";
import {
  LAUNCHER_PHASES,
  PREVIEW_ACTIONS,
  PREVIEW_CODES,
  RELEASE_SOURCES,
  UPDATE_OUTCOMES,
  UPDATE_REASON_CODES,
  UPDATE_RESULT_LIMITS,
  UPDATE_STEP_STATES,
  type UpdateCheckMode,
  upgradeLegacyResult,
} from "@zetta/core/update-check";
import type { Launcher } from "./launcher";

const digest = (value: string) => createHash("sha256").update(value).digest();
const commit = z.union([z.string().regex(/^[0-9a-f]{7,64}$/i), z.null()]);
const { steps, stepName, logLines, logLineWire, reasonText, maxStepMs } = UPDATE_RESULT_LIMITS;
const base = {
  from: z.string().max(64),
  to: z.string().max(64),
  at: z.string().max(40),
  logFile: z.string().max(400),
};
const step = z.strictObject({
  name: z.string().max(stepName),
  state: z.enum(UPDATE_STEP_STATES),
  ms: z.number().int().min(0).max(maxStepMs),
});
const result = z.strictObject({
  ...base,
  outcome: z.enum(UPDATE_OUTCOMES),
  reason: z.union([
    z.strictObject({ code: z.enum(UPDATE_REASON_CODES), text: z.string().max(reasonText) }),
    z.null(),
  ]),
  startedAt: z.string().max(40),
  finishedAt: z.string().max(40),
  steps: z.array(step).max(steps),
  logTail: z.array(z.string().max(logLineWire)).max(logLines),
});
/** The five fields a host reported before results said why. Accepted so a server updated before its updater still works, and the other way round. */
const legacyResult = z
  .strictObject({ ...base, outcome: z.enum(["done", "failed"]) })
  .transform(upgradeLegacyResult);
/** What an update would do (see `UpdatePreview` in @zetta/core/update-check). Hex commits and short dates only: the page shows them. */
const hex = z.string().regex(/^[0-9a-f]{7,64}$/);
const when = z.union([z.string().max(40), z.null()]);
const preview = z.strictObject({
  action: z.enum(PREVIEW_ACTIONS),
  code: z.union([z.enum(PREVIEW_CODES), z.null()]),
  running: z.union([
    z.strictObject({ commit: hex, date: when, source: z.enum(RELEASE_SOURCES) }),
    z.null(),
  ]),
  remote: z.strictObject({ commit: hex, date: when }),
});
/** The update that runs now (see `UpdateProgress` in @zetta/core/update-check): the same step object as a result, and the one that has not ended. */
const progress = z.strictObject({
  startedAt: z.string().max(40),
  current: z.union([z.string().max(stepName), z.null()]),
  steps: z.array(step).max(steps),
});
const report = z.strictObject({
  phase: z.enum(LAUNCHER_PHASES),
  head: commit,
  remoteHead: commit,
  lastResult: z.union([result, legacyResult, z.null()]),
  // Optional: an updater older than this field does not send it.
  preview: preview.nullish(),
  // Optional too: an updater older than this field does not send it.
  progress: progress.nullish(),
});

/**
 * `POST /api/launcher/heartbeat`: how the `zetta` program that runs this server on the host reports and receives what to do (see
 * ./launcher.ts). It is not a page route: it needs the launcher token that `zetta start` wrote into the `.env` next to docker-compose.yml
 * and that compose hands to this server. The server cannot see the real address of the caller from inside a container, so the token is
 * the whole check. A wrong or missing token answers 404 like a route that does not exist, and the same compare runs for every failure.
 * The body is read and checked after the token, so a caller without it cannot tell the route from a missing one by how it validates.
 * Without a token configured the route is not mounted at all.
 */
export function createLauncherRoutes(
  launcher: Launcher,
  token: string,
  /** The "Check for updates" switch. The program on the host reads it from every answer: with it off it asks git for nothing on its own. */
  checkMode: () => Promise<UpdateCheckMode> = async () => "on",
) {
  const expected = digest(token);
  return (
    new Elysia({ name: "launcher", prefix: "/api/launcher" })
      .onBeforeHandle(({ request, status }) => {
        const header = request.headers.get("authorization") ?? "";
        const given = header.startsWith("Bearer ") ? header.slice(7) : "";
        if (!timingSafeEqual(digest(given), expected)) return status(404);
      })
      // `text/plain`: the body arrives as text whatever the caller sent, so Elysia's own parser cannot answer 400 before the token is checked.
      .post(
        "/heartbeat",
        async ({ body, status }) => {
          let json: unknown;
          try {
            json = JSON.parse(String(body));
          } catch {
            return status(422);
          }
          const parsed = report.safeParse(json);
          if (!parsed.success) return status(422);
          return {
            ...launcher.heartbeat(parsed.data),
            check: await checkMode().catch(() => "on" as const),
          };
        },
        { parse: "text/plain" },
      )
  );
}

import type { Database } from "@zetta/db";
import { Elysia } from "elysia";
import { z } from "zod";

import { audit } from "../features/audit";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { HISTORY_IMPORT_ERRORS, HistoryImportError } from "./parse";
import type { HistoryImport } from "./service";

export type HistoryImportServices = {
  access: ReturnType<typeof createIdentityAccess>;
  db: Database;
  historyImport: HistoryImport;
};

/**
 * The upload travels inside JSON like every other file here: `base64` for the archive, `utf8` for a conversations file sent as text.
 * The length here only keeps the request inside the server's body limit; the exact limits are the importer's, counted in bytes.
 */
const importBody = z.strictObject({
  botId: z.string().uuid(),
  file: z.strictObject({
    content: z.string().min(1).max(14_100_000),
    encoding: z.enum(["utf8", "base64"]),
  }),
});

/** Chat history import (conversations from another assistant into chats with a bot). Typed as a bare Elysia like the other modules. */
export function createHistoryImportRoutes(
  { access, db, historyImport }: HistoryImportServices,
  trustedOrigins: readonly string[],
): Elysia<"/api"> {
  const mapError = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof HistoryImportError)
      return fail(HISTORY_IMPORT_ERRORS[e.code][0], e.code, e.message);
    if (e instanceof z.ZodError)
      return fail(
        400,
        "INVALID_REQUEST",
        e.issues[0]?.message ?? "Check the details and try again.",
      );
    console.error(
      `history-import: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`,
    );
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const g = createGuardedRoute({ access, trustedOrigins, mapError });

  const routes = new Elysia({ prefix: "/api", normalize: false }).post(
    "/history-import",
    g(async ({ actor, body }) => {
      const input = importBody.parse(body);
      const bytes =
        input.file.encoding === "base64"
          ? new Uint8Array(Buffer.from(input.file.content, "base64"))
          : new TextEncoder().encode(input.file.content);
      const result = await historyImport.importFile(actor, input.botId, bytes);
      await audit(db, actor.userId, {
        kind: "tool_call",
        outcome: "ok",
        detail: "history:import",
        botId: input.botId,
        subjectId: input.botId,
      });
      return { result };
    }),
  );
  return routes as unknown as Elysia<"/api">;
}

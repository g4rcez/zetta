import { Elysia } from "elysia";
import { z } from "zod";
import { envNumber } from "../env-number";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { TerminalError, type Terminal } from "./service";

export type TerminalServices = {
  access: ReturnType<typeof createIdentityAccess>;
  terminal: Terminal;
};

const start = z.strictObject({
  /** `server` (the sandbox) or `device:<id>` (one of the person's computers). */
  target: z.string().max(60),
  command: z.string().min(1).max(2_000),
  /** The person said yes to the extra question a command that deletes, uses root or sends mail asks. */
  confirm: z.literal("guarded").optional(),
});

/** What the person reads for a computer that cannot be used, by the reason the service gives. */
const UNAVAILABLE: Record<string, string> = {
  offline: "That computer is not connected right now.",
  off: "That computer does not take commands from your other devices. Turn on “Let my other devices answer” in the desktop app.",
  server:
    "This server has nowhere safe to run a command. Ask the administrator to set up the container runner.",
};

function mapError(e: unknown) {
  if (e instanceof AccessError) return accessFail(e);
  if (e instanceof z.ZodError)
    return fail(400, "INVALID_REQUEST", "Check the details and try again.");
  if (e instanceof TerminalError) {
    switch (e.code) {
      case "NOT_FOUND":
        return fail(404, "NOT_FOUND", "That run or computer does not exist.");
      case "NEEDS_CONFIRM":
        return fail(
          409,
          "NEEDS_CONFIRM",
          `This command uses ${e.detail ?? "a command that needs confirming"}. Confirm to run it.`,
        );
      case "BUSY":
        return fail(429, "BUSY", "Too many commands are running. Stop one or wait for it to end.");
      case "UNAVAILABLE":
        return fail(
          503,
          "UNAVAILABLE",
          UNAVAILABLE[e.detail ?? ""] ?? "That cannot be used right now.",
        );
      default:
        return fail(400, "INVALID_REQUEST", "Check the command and try again.");
    }
  }
  return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
}

/**
 * Commands the person runs from any of their devices (modules/terminal).
 * - `POST /api/terminal/runs`: starts one and answers its id.
 * - `GET /api/terminal/runs/:id/output`: what it printed, from the start, then as it prints, as server-sent events (`chunk`, then `end`).
 * - `DELETE /api/terminal/runs/:id`: stops it.
 */
export function createTerminalRoutes(
  { access, terminal }: TerminalServices,
  trustedOrigins: readonly string[],
): Elysia {
  const g = createGuardedRoute({
    access: { requireActive: (headers) => access.requireActive(headers) },
    trustedOrigins,
    mapError,
  });
  return new Elysia({ prefix: "/api/terminal", normalize: false })
    .post(
      "/runs",
      g(async ({ actor, body }) => ({
        runId: (await terminal.start(actor, start.parse(body))).runId,
      })) as never,
    )
    .delete(
      "/runs/:id",
      g(
        async ({ actor, params }) => (terminal.cancel(actor, String(params.id)), { ok: true }),
      ) as never,
    )
    .get("/runs/:id/output", async ({ request, params }) => {
      try {
        const actor = await access.requireActive(request.headers);
        const events = terminal.follow(actor, String(params.id), request.signal);
        const encoder = new TextEncoder();
        let beat: ReturnType<typeof setInterval> | undefined;
        return new Response(
          new ReadableStream({
            async start(controller) {
              const send = (text: string) => {
                try {
                  controller.enqueue(encoder.encode(text));
                } catch {
                  /* closed */
                }
              };
              // The page is connected as soon as the first bytes arrive, however long the command stays quiet.
              send("retry: 5000\n: ok\n\n");
              // A quiet command (a long sleep) must not look like a dead connection to a proxy.
              beat = setInterval(
                () => send(": ping\n\n"),
                envNumber(process.env.ZETTA_SSE_HEARTBEAT_MS, 30_000),
              );
              try {
                for await (const event of events) send(`data: ${JSON.stringify(event)}\n\n`);
              } catch {
                send(`data: ${JSON.stringify({ type: "error" })}\n\n`);
              } finally {
                clearInterval(beat);
                try {
                  controller.close();
                } catch {
                  /* closed */
                }
              }
            },
            cancel() {
              clearInterval(beat);
            },
          }),
          {
            headers: {
              "content-type": "text/event-stream",
              "cache-control": "no-store",
              "x-accel-buffering": "no",
            },
          },
        );
      } catch (e) {
        return mapError(e);
      }
    }) as unknown as Elysia;
}

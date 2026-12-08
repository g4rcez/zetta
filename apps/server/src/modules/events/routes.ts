import { topics } from "@zetta/core/live-topics";
import { Elysia } from "elysia";

import { AccessError, type createIdentityAccess } from "../identity/access";
import type { EventBus } from "./bus";
import type { SessionPresence } from "./presence";
import { accessFail, fail } from "../http-response";
import { envNumber } from "../env-number";

export type EventServices = {
  access: ReturnType<typeof createIdentityAccess>;
  bus: EventBus;
  /**
   * With both of these, an open stream marks its sign-in session online (`last_active_at`) and closes itself once the session is gone,
   * so signing a device out from another one also ends its stream. Without them the stream only carries events.
   */
  presence?: SessionPresence;
  currentSessionId?: (headers: Headers) => Promise<string | undefined>;
};

/**
 * One person with many tabs open is normal; this stops a loop from holding the process's sockets. Past it, the oldest stream is
 * closed (with an `evicted` event) instead of refusing the new one, so the tab the person is looking at always gets a stream.
 */
const MAX_STREAMS_PER_USER = 10;

export function createEventRoutes(
  { access, bus, presence, currentSessionId }: EventServices,
  _trustedOrigins: readonly string[],
) {
  return new Elysia({ prefix: "/api/events", normalize: false }).get("/", async ({ request }) => {
    try {
      const actor = await access.requireActive(request.headers);
      const sessionId =
        presence && currentSessionId ? await currentSessionId(request.headers) : undefined;
      const encoder = new TextEncoder();
      let beat: ReturnType<typeof setInterval> | undefined;
      let stop = () => {};
      let close = () => {};
      let ended = false;
      // Idempotent: runs on cancel, on an aborted request (a dropped socket frees its slot at once) and on eviction.
      const end = () => {
        if (ended) return;
        ended = true;
        clearInterval(beat);
        stop();
        close();
      };
      request.signal.addEventListener("abort", end, { once: true });
      // Marks the session online, and ends the stream when the session no longer exists. A busy database only skips one beat.
      const beatPresence = async () => {
        if (!presence || !sessionId) return;
        try {
          const state = await presence.touch(actor.userId, sessionId);
          if (!state.alive) return end();
          if (state.cameOnline) bus.publish([actor.userId], topics.sessions);
        } catch {
          /* tried again at the next beat */
        }
      };
      return new Response(
        new ReadableStream({
          start(controller) {
            const send = (frame: string) => {
              try {
                controller.enqueue(encoder.encode(frame));
              } catch {
                /* closed */
              }
            };
            close = () => {
              try {
                controller.close();
              } catch {
                /* closed */
              }
            };
            // The browser reports the stream as open when the first bytes arrive; `retry` sets its own reconnect delay.
            send("retry: 5000\n: ok\n\n");
            // A comment frame keeps proxies and the server's idle timeout from closing a quiet stream.
            beat = setInterval(
              () => {
                send(": ping\n\n");
                void beatPresence();
              },
              envNumber(process.env.ZETTA_SSE_HEARTBEAT_MS, 30_000),
            );
            void beatPresence();
            stop = bus.subscribe(
              actor.userId,
              (topic) => send(`data: ${JSON.stringify({ topic })}\n\n`),
              {
                max: MAX_STREAMS_PER_USER,
                onEvict: () => {
                  send("event: evicted\ndata: {}\n\n");
                  end();
                },
              },
            );
            if (request.signal.aborted) end();
          },
          cancel: end,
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
      if (e instanceof AccessError) return accessFail(e);
      return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
    }
  });
}

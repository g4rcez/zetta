import { uuidv7 } from "@zetta/core/uuid";
import {
  CANVAS_CLOSE,
  CANVAS_LIMITS,
  CANVAS_SHARE_ROLES,
  CANVAS_VISIBILITIES,
  canEdit,
} from "@zetta/core/canvas";
import { tenant } from "@zetta/db";
import { Elysia } from "elysia";
import { z } from "zod";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type ActiveActor, type createIdentityAccess } from "../identity/access";
import { pageQuery } from "../pagination";
import { createLimiter, type CanvasConn, type CanvasHub } from "./live";
import { MAX_FRAME_BYTES, parseClientMessage } from "./protocol";
import {
  CANVAS_ERRORS,
  CANVAS_SCOPES,
  CanvasError,
  type Canvases,
  type SavedMessage,
} from "./service";

export type CanvasServices = {
  access: ReturnType<typeof createIdentityAccess>;
  canvases: Canvases;
  hub: CanvasHub;
};

const uuid = z.string().uuid();
const title = z.string().min(1).max(CANVAS_LIMITS.titleChars);
const version = z.number().int().min(1).max(2_147_483_647);
const listQuery = pageQuery.extend({
  scope: z.enum(CANVAS_SCOPES).default("all"),
  q: z.string().max(200).optional(),
});
const createBody = z.strictObject({ title });
const renameBody = z.strictObject({ title, expectedVersion: version });
const sharingBody = z.strictObject({
  expectedVersion: version,
  visibility: z.enum(CANVAS_VISIBILITIES),
  teamRole: z.enum(CANVAS_SHARE_ROLES).optional(),
  people: z
    .array(z.strictObject({ userId: z.string().min(1).max(200), role: z.enum(CANVAS_SHARE_ROLES) }))
    .max(CANVAS_LIMITS.sharedPeople)
    .optional(),
});
const sendContextBody = z.strictObject({ skip: z.array(uuid).max(CANVAS_LIMITS.nodes).optional() });
// base64 of 10 MB is 13.4 MB: the server's body limit (16 MB) is the outer wall, this is the exact one.
const assetBody = z.strictObject({
  name: z.string().min(1).max(200),
  mimeType: z.string().min(1).max(100),
  dataBase64: z
    .string()
    .min(1)
    .max(Math.ceil((CANVAS_LIMITS.assetBytes * 4) / 3) + 8),
});

type Socket = {
  conn?: CanvasConn;
  /** What the socket opened with: it is done when the board was joined, or refused. */
  ready: Promise<void>;
  /** The saved changes of one socket apply in the order they were sent. */
  queue: Promise<void>;
  limit: ReturnType<typeof createLimiter>;
  actor: ActiveActor;
};

/** The canvases of a person: the list, one board, who it is shared with, its pictures, and the socket that keeps a board live. */
export function createCanvasRoutes(
  { access, canvases, hub }: CanvasServices,
  trustedOrigins: readonly string[],
): Elysia<"/api"> {
  const mapError = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof CanvasError) return fail(CANVAS_ERRORS[e.code][0], e.code, e.message);
    if (e instanceof z.ZodError)
      return fail(
        400,
        "INVALID_REQUEST",
        e.issues[0]?.message ?? "Check the details and try again.",
      );
    console.error(`canvas: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  const sockets = new Map<object, Socket>();

  const send = (socket: Socket, message: object) => {
    try {
      socket.conn?.socket.send(JSON.stringify(message));
    } catch {
      /* closed */
    }
  };
  const refuse = (socket: Socket, e: unknown) => {
    if (e instanceof CanvasError)
      return send(socket, { type: "error", code: e.code, message: e.message });
    if (e instanceof AccessError)
      return send(socket, { type: "error", code: e.code, message: e.message });
    console.error(`canvas: socket error name=${(e as Error | undefined)?.name ?? typeof e}`);
    send(socket, { type: "error", code: "UNAVAILABLE", message: "Something went wrong." });
  };

  /** One frame from a socket: presence and drags are relayed, a change is saved and broadcast. */
  async function handle(socket: Socket, raw: unknown) {
    const conn = socket.conn!;
    const msg = parseClientMessage(raw);
    if (!msg)
      return send(socket, {
        type: "error",
        code: "INVALID",
        message: "That message was not understood.",
      });
    if (
      msg.type === "cursor" ||
      msg.type === "select" ||
      msg.type === "editing" ||
      (msg.type === "node.move" && !msg.final)
    ) {
      if (!socket.limit("ephemeral")) return;
      if (msg.type === "cursor") return hub.update(conn, { cursor: { x: msg.x, y: msg.y } });
      if (msg.type === "select") return hub.update(conn, { selected: msg.ids });
      if (msg.type === "editing") return hub.update(conn, { editing: msg.nodeId });
      // A drag is shown to the others and never saved: the drop saves it.
      if (msg.type === "node.move" && canEdit(conn.role))
        hub.broadcast(conn.canvasId, { type: "drag", by: conn.userId, moves: msg.moves }, conn.id);
      return;
    }
    if (!socket.limit("saved"))
      return send(socket, {
        type: "error",
        code: "SLOW_DOWN",
        message: "Too many changes at once.",
      });
    try {
      await tenant.run(socket.actor.workspaceId!, () =>
        canvases.apply(socket.actor, conn.canvasId, msg as SavedMessage),
      );
    } catch (e) {
      refuse(socket, e);
    }
  }

  const routes = new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/canvases",
      g(async ({ actor, query }) => canvases.list(actor, listQuery.parse(query))),
    )
    .post(
      "/canvases",
      g(async ({ actor, body }) => canvases.create(actor, createBody.parse(body)), 201),
    )
    .get(
      "/canvases/:id",
      g(async ({ actor, params }) => canvases.snapshot(actor, uuid.parse(params.id))),
    )
    .patch(
      "/canvases/:id",
      g(async ({ actor, params, body }) =>
        canvases.rename(actor, uuid.parse(params.id), renameBody.parse(body)),
      ),
    )
    .delete(
      "/canvases/:id",
      g(async ({ actor, params }) => canvases.remove(actor, uuid.parse(params.id))),
    )
    .get(
      "/canvases/:id/sharing",
      g(async ({ actor, params, query }) =>
        canvases.readSharing(actor, uuid.parse(params.id), pageQuery.parse(query)),
      ),
    )
    .put(
      "/canvases/:id/sharing",
      g(async ({ actor, params, body }) =>
        canvases.setSharing(actor, uuid.parse(params.id), sharingBody.parse(body)),
      ),
    )
    .post(
      "/canvases/:id/assets",
      g(
        async ({ actor, params, body }) =>
          canvases.addAsset(actor, uuid.parse(params.id), assetBody.parse(body)),
        201,
      ),
    )
    .post(
      "/canvases/:id/nodes/:nodeId/send-context",
      g(async ({ actor, params, body }) =>
        canvases.sendContext(
          actor,
          uuid.parse(params.id),
          uuid.parse(params.nodeId),
          sendContextBody.parse(body ?? {}).skip,
        ),
      ),
    )
    .get("/canvases/:id/assets/:assetId/content", async ({ request, params }) => {
      try {
        const actor = await access.requireActive(request.headers);
        const f = await canvases.assetFile(
          actor,
          uuid.parse(params.id),
          uuid.parse(params.assetId),
        );
        const file = Bun.file(f.path);
        if (!(await file.exists())) return fail(404, "NOT_FOUND", "That picture is not available.");
        return new Response(file, {
          headers: {
            "content-type": f.mimeType,
            "content-disposition": "inline",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "cache-control": "private, max-age=31536000, immutable",
          },
        });
      } catch (e) {
        return mapError(e);
      }
    })
    .derive(async ({ request }) => ({
      // The browser sends the session cookie with the upgrade: the socket knows who it is before it opens.
      liveActor: await access.requireActive(request.headers).catch(() => null),
    }))
    .ws("/canvases/:id/live", {
      idleTimeout: 120,
      sendPings: true,
      maxPayloadLength: MAX_FRAME_BYTES,
      beforeHandle({ request, liveActor, status }) {
        // An upgrade is a GET, which the shared origin guard lets through, so the origin is checked here: a page of another site must not
        // open a board's socket with the person's cookie.
        const origin = request.headers.get("origin");
        if (!origin || !trustedOrigins.includes(origin))
          return fail(
            403,
            "UNTRUSTED_ORIGIN",
            "Open Zetta from its trusted application and try again.",
          );
        if (!liveActor?.workspaceId) return status(401);
      },
      open(ws) {
        const actor = ws.data.liveActor!;
        const canvasId = uuid.safeParse(ws.data.params.id);
        const socket: Socket = {
          actor,
          limit: createLimiter(),
          queue: Promise.resolve(),
          ready: Promise.resolve(),
        };
        sockets.set(ws.raw, socket);
        socket.ready = (async () => {
          if (!canvasId.success) return void ws.raw.close(CANVAS_CLOSE.noAccess, "No such canvas.");
          try {
            // A socket's callbacks run outside the request that opened it: each works in the person's own workspace.
            const info = await tenant.run(actor.workspaceId!, () =>
              canvases.connect(actor, canvasId.data),
            );
            const conn: CanvasConn = {
              id: uuidv7(),
              canvasId: canvasId.data,
              userId: actor.userId,
              name: info.name,
              role: info.role,
              socket: {
                send: (text) => void ws.raw.send(text),
                close: (code, reason) => ws.raw.close(code, reason.slice(0, 100)),
              },
            };
            socket.conn = conn;
            ws.raw.send(
              JSON.stringify({ type: "hello", seq: info.seq, role: info.role, self: conn.id }),
            );
            hub.join(conn);
          } catch {
            ws.raw.close(CANVAS_CLOSE.noAccess, "No such canvas.");
          }
        })();
      },
      message(ws, message) {
        const socket = sockets.get(ws.raw);
        if (!socket) return;
        socket.queue = socket.queue
          .then(() => socket.ready)
          .then(() => (socket.conn ? handle(socket, message) : undefined))
          .catch((e) => refuse(socket, e));
      },
      close(ws) {
        const socket = sockets.get(ws.raw);
        sockets.delete(ws.raw);
        if (socket?.conn) hub.leave(socket.conn);
      },
    });
  return routes as unknown as Elysia<"/api">;
}

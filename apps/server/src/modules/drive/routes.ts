import { tenant } from "@zetta/db";
import { uuidv7 } from "@zetta/core/uuid";
import { Elysia } from "elysia";
import { z } from "zod";
import { MAX_ARTIFACT_BYTES } from "../artifacts/storage";
import { serveArtifactFile } from "../artifacts/routes";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { accessFail, createGuardedRoute, fail, out, rejectUntrustedOrigin } from "../http-response";
import { pageQuery } from "../pagination";
import { DOC_CLOSE, createDocLimiter, type DocConn, type DocHub } from "./doc-hub";
import { MAX_UPDATE_BYTES, type Docs } from "./docs";
import { DRIVE_NAME_MAX, DRIVE_VISIBILITIES, DriveError, SHARE_LIMIT, type Drive } from "./service";

export type DriveServices = {
  access: ReturnType<typeof createIdentityAccess>;
  drive: Drive;
  /** Documents edited together. Without them a document is a plain file. */
  docs?: Docs;
  hub?: DocHub;
};

const uuid = z.string().uuid();
const name = z.string().min(1).max(DRIVE_NAME_MAX);
const listQuery = pageQuery.extend({
  /** The folder to list; absent: the top. */
  parent: uuid.optional(),
  q: z.string().trim().max(200).optional(),
  /** `trash=1`: the person's own deleted nodes. */
  trash: z.enum(["1"]).optional(),
});
const folder = z.strictObject({ parentId: uuid.nullish(), name });
const rename = z.strictObject({ name });
const move = z.strictObject({ parentId: uuid.nullable() });
const share = z.strictObject({
  visibility: z.enum(DRIVE_VISIBILITIES),
  userIds: z.array(z.string().min(1).max(128)).max(SHARE_LIMIT).optional(),
  editorIds: z.array(z.string().min(1).max(128)).max(SHARE_LIMIT).optional(),
});
const upload = z.strictObject({ fileName: name, parent: uuid.optional() });
const newDoc = z.strictObject({
  parentId: uuid.nullish(),
  name,
  content: z.string().max(250_000).optional(),
});
const revisionNumber = z.coerce.number().int().min(1).max(1_000_000);
/** A frame from a document's socket: an edit or where the person is, each a base64 string. */
const frame = z.discriminatedUnion("t", [
  z.strictObject({
    t: z.literal("update"),
    u: z.string().max(Math.ceil((MAX_UPDATE_BYTES * 4) / 3) + 8),
  }),
  z.strictObject({ t: z.literal("aware"), a: z.string().max(8_000) }),
]);

const STATUS: Record<DriveError["code"], number> = {
  BAD_NAME: 400,
  BAD_SHARE: 400,
  INVALID: 400,
  NOT_FOLDER: 400,
  NOT_FILE: 400,
  NAME_TAKEN: 409,
  CYCLE: 409,
  TOO_DEEP: 409,
  NOT_DELETED: 409,
  TOO_LARGE: 413,
  QUOTA: 413,
};

/** The workspace drive: folders and files that people and bots share (plans/035 a). */
export function createDriveRoutes(
  { access, drive, docs, hub }: DriveServices,
  trustedOrigins: readonly string[],
) {
  const sockets = new WeakMap<
    object,
    { conn?: DocConn; ready: Promise<unknown>; queue: Promise<unknown> }
  >();
  const mapError = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof DriveError) return fail(STATUS[e.code], e.code, e.message);
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    console.error(`drive: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  const id = (params: Record<string, string>) => uuid.parse(params.id);
  return (
    new Elysia({ prefix: "/api/drive", normalize: false })
      .get(
        "/",
        g(async ({ actor, query }) => {
          const { cursor, limit, parent, q, trash } = listQuery.parse(query);
          return drive.list(
            actor,
            { parentId: parent ?? null, q, trash: trash === "1" },
            { ...(cursor ? { cursor } : {}), limit },
          );
        }),
      )
      .get(
        "/:id",
        g(async ({ actor, params, query }) =>
          drive.get(actor, id(params), (query as Record<string, string>).trash === "1"),
        ),
      )
      .post(
        "/folders",
        g(
          async ({ actor, body }) => ({
            node: await drive.createFolder(actor, folder.parse(body)),
          }),
          201,
        ),
      )
      // A file as the raw body, so a large file is never held in memory (the browser streams a File as it is).
      .post(
        "/files",
        async ({ request }) => {
          try {
            const denied = rejectUntrustedOrigin(request, trustedOrigins);
            if (denied) return denied;
            const actor = await access.requireActive(request.headers);
            const q = upload.parse(Object.fromEntries(new URL(request.url).searchParams));
            if (Number(request.headers.get("content-length") ?? 0) > MAX_ARTIFACT_BYTES)
              throw new DriveError("TOO_LARGE", "That file is too large.");
            if (!request.body) throw new DriveError("INVALID", "Send the file as the body.");
            const node = await drive.uploadFile(actor, {
              parentId: q.parent ?? null,
              fileName: q.fileName,
              mimeType: request.headers.get("content-type") ?? undefined,
              body: request.body,
            });
            return out({ node }, 201);
          } catch (e) {
            return mapError(e);
          }
        },
        { parse: "none" },
      )
      .patch(
        "/:id",
        g(async ({ actor, params, body }) => ({
          node: await drive.rename(actor, id(params), rename.parse(body).name),
        })),
      )
      .post(
        "/:id/move",
        g(async ({ actor, params, body }) => ({
          node: await drive.move(actor, id(params), move.parse(body).parentId),
        })),
      )
      .post(
        "/:id/share",
        g(async ({ actor, params, body }) => {
          const v = share.parse(body);
          return { node: await drive.setVisibility(actor, id(params), v) };
        }),
      )
      .delete(
        "/:id",
        g(async ({ actor, params }) => drive.remove(actor, id(params))),
      )
      .post(
        "/:id/restore",
        g(async ({ actor, params }) => ({ node: await drive.restore(actor, id(params)) })),
      )
      .delete(
        "/:id/purge",
        g(async ({ actor, params }) => drive.purge(actor, id(params))),
      )
      .post(
        "/docs",
        g(async ({ actor, body }) => {
          if (!docs) throw new DriveError("INVALID", "Documents are not available on this server.");
          return { node: await docs.create(actor, newDoc.parse(body)) };
        }, 201),
      )
      .post(
        "/:id/doc",
        g(async ({ actor, params }) => {
          if (!docs) throw new DriveError("INVALID", "Documents are not available on this server.");
          return { node: await docs.convert(actor, id(params)) };
        }),
      )
      .get(
        "/:id/doc",
        g(async ({ actor, params }) => {
          if (!docs) throw new AccessError("NOT_FOUND");
          const { node, role } = await docs.access(actor, id(params));
          return { node, role };
        }),
      )
      .get(
        "/:id/doc/revisions",
        g(async ({ actor, params }) => {
          if (!docs) throw new AccessError("NOT_FOUND");
          return { items: await docs.revisions(actor, id(params)), nextCursor: null };
        }),
      )
      .get(
        "/:id/doc/revisions/:number",
        g(async ({ actor, params }) => {
          if (!docs) throw new AccessError("NOT_FOUND");
          return {
            revision: await docs.revision(actor, id(params), revisionNumber.parse(params.number)),
          };
        }),
      )
      .post(
        "/:id/doc/revisions/:number/restore",
        g(async ({ actor, params }) => {
          if (!docs) throw new AccessError("NOT_FOUND");
          return docs.restoreRevision(actor, id(params), revisionNumber.parse(params.number));
        }),
      )
      .get("/:id/content", async ({ request, params }) => {
        try {
          const actor = await access.requireActive(request.headers);
          const { row, path } = await drive.file(actor, id(params));
          if (!(await Bun.file(path).exists()))
            return fail(404, "NOT_FOUND", "That file is not available.");
          return await serveArtifactFile(request, row, path);
        } catch (e) {
          return mapError(e);
        }
      })
      .derive(async ({ request }) => ({
        // The browser sends the session cookie with the upgrade: the socket knows who it is before it opens.
        liveActor: await access.requireActive(request.headers).catch(() => null),
      }))
      .ws("/:id/doc/live", {
        idleTimeout: 120,
        sendPings: true,
        maxPayloadLength: MAX_UPDATE_BYTES * 2,
        beforeHandle({ request, liveActor, status }) {
          // An upgrade is a GET, which the shared origin guard lets through, so the origin is checked here: a page of another site must
          // not open a document's socket with the person's cookie.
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
          const docId = uuid.safeParse(ws.data.params.id);
          const socket: { conn?: DocConn; ready: Promise<unknown>; queue: Promise<unknown> } = {
            ready: Promise.resolve(),
            queue: Promise.resolve(),
          };
          sockets.set(ws.raw, socket);
          socket.ready = (async () => {
            if (!docId.success || !docs || !hub)
              return void ws.raw.close(DOC_CLOSE.noAccess, "No such document.");
            try {
              // A socket's callbacks run outside the request that opened it: each works in the person's own workspace.
              socket.conn = await tenant.run(actor.workspaceId!, async () => {
                const { role } = await docs.access(actor, docId.data);
                const made: DocConn = {
                  id: uuidv7(),
                  docId: docId.data,
                  actor,
                  name: actor.userId,
                  role,
                  limit: createDocLimiter(),
                  socket: {
                    send: (text) => void ws.raw.send(text),
                    close: (code, reason) => ws.raw.close(code, reason.slice(0, 100)),
                  },
                };
                await hub.join(made, actor.workspaceId!);
                return made;
              });
            } catch {
              ws.raw.close(DOC_CLOSE.noAccess, "No such document.");
            }
          })();
        },
        message(ws, message) {
          const socket = sockets.get(ws.raw);
          if (!socket) return;
          socket.queue = socket.queue
            .then(() => socket.ready)
            .then(async () => {
              const conn = socket.conn;
              if (!conn || !hub) return;
              const parsed = frame.safeParse(
                typeof message === "string" ? JSON.parse(message) : message,
              );
              if (!parsed.success)
                return void conn.socket.send(JSON.stringify({ t: "error", code: "INVALID" }));
              if (parsed.data.t === "update") await hub.edit(conn, parsed.data.u);
              else hub.aware(conn, parsed.data.a);
            })
            .catch(() => {
              try {
                ws.raw.send(JSON.stringify({ t: "error", code: "INVALID" }));
              } catch {
                /* closed */
              }
            });
        },
        close(ws) {
          const socket = sockets.get(ws.raw);
          sockets.delete(ws.raw);
          if (socket?.conn) hub?.leave(socket.conn);
        },
      })
  );
}

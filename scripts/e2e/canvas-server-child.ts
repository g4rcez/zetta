// One API process for canvas-two-servers.ts: the real app with the canvas routes and the real Postgres relay, on the database it is given.
// Environment: CANVAS_DB (connection string), CANVAS_PORT, CANVAS_WORKSPACE, CANVAS_WEB (the allowed origin).
import { createDb, tenant } from "../../packages/db/src/index";
import { sql } from "../../packages/db/src/query";
import { createApp } from "../../apps/server/src/app";
import { canvasHub } from "../../apps/server/src/modules/canvas/live";
import { createCanvases } from "../../apps/server/src/modules/canvas/service";
import { startPgSignals } from "../../apps/server/src/modules/events/pg-signals";
import { createIdentityAccess } from "../../apps/server/src/modules/identity/access";

const url = process.env.CANVAS_DB!;
const port = Number(process.env.CANVAS_PORT);
const workspaceId = process.env.CANVAS_WORKSPACE!;
const web = process.env.CANVAS_WEB!;
const db = createDb({ DATABASE_URL: url } as never);
const access = createIdentityAccess(
  {
    api: {
      async getSession({ headers }) {
        const id = headers.get("x-test-user");
        return id ? { user: { id } } : null;
      },
    },
  },
  (async () => ({ isAdmin: false, workspaceId })) as never,
);
startPgSignals({
  connectionString: url,
  notify: (channel, payload) => db.execute(sql`select pg_notify(${channel}, ${payload})`),
  onError: (e) => console.error("[relay]", e instanceof Error ? e.message : e),
});
const app = createApp({
  auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
  canvas: { access, canvases: createCanvases(db, { hub: canvasHub }), hub: canvasHub },
  webOrigin: web,
  desktopOrigins: [],
  drain: () => {},
} as never);
app.listen({ port, hostname: "127.0.0.1" });
void tenant;
console.log(`ready ${port}`);

// Two real server processes on one Postgres, with the real relay between them (docs/decisions/creative-canvas.md): a person with a canvas
// open on one process sees what another person does on the other process, and the other way round, because the processes tell each other
// through NOTIFY. No model and no browser; each process is a separate `bun` with its own app and its own live hub.
//   bun scripts/e2e/canvas-two-servers.ts
import { uuidv7 } from "../../packages/core/src/uuid";
import { tenant } from "../../packages/db/src/index";
import { user } from "../../packages/db/src/schema/auth";
import { membership } from "../../packages/db/src/schema/identity";
import { workspace, workspaceMember } from "../../packages/db/src/schema/workspaces";
import { createCanvasHub } from "../../apps/server/src/modules/canvas/live";
import { createCanvases } from "../../apps/server/src/modules/canvas/service";
import { throwawayDb } from "./db";
import { createReport } from "./report";

const report = createReport(
  "canvas-two-servers",
  "The canvas relay between two real server processes",
);
const { db, url, stop } = await throwawayDb();
const WEB = "http://web.example.invalid";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const children: ReturnType<typeof Bun.spawn>[] = [];
const sockets: WebSocket[] = [];
try {
  const now = new Date();
  const people = [`e2e-two-a-${uuidv7().slice(-8)}`, `e2e-two-b-${uuidv7().slice(-8)}`] as const;
  const [ana, bo] = people;
  const workspaceId = (
    await db.select({ id: workspace.id }).from(workspace).orderBy(workspace.createdAt).limit(1)
  )[0]!.id;
  for (const id of people) {
    await db.insert(user).values({
      id,
      name: id,
      email: `${id}@example.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: id, status: "active", joinedAt: now, updatedAt: now });
    await db
      .insert(workspaceMember)
      .values({ workspaceId, userId: id, role: "member", status: "active" });
  }
  const hub = createCanvasHub({ delayMs: 0 });
  const seeding = createCanvases(db, { hub });
  const owner = { userId: ana, isAdmin: false, workspaceId } as never;
  const board = await tenant.run(workspaceId, async () => {
    const made = await seeding.create(owner, { title: "Shared board" });
    const snap = await seeding.snapshot(owner, made.id);
    await seeding.setSharing(owner, made.id, {
      expectedVersion: snap.canvas.version,
      visibility: "team",
      teamRole: "edit",
    } as never);
    return made;
  });
  hub.stop();

  const ports = [47311, 47312];
  for (const port of ports)
    children.push(
      Bun.spawn(["bun", new URL("./canvas-server-child.ts", import.meta.url).pathname], {
        env: {
          ...process.env,
          CANVAS_DB: url,
          CANVAS_PORT: String(port),
          CANVAS_WORKSPACE: workspaceId,
          CANVAS_WEB: WEB,
        },
        stdout: "ignore",
        stderr: "inherit",
      }),
    );
  for (const port of ports) {
    for (let i = 0; ; i++) {
      const up = await fetch(`http://127.0.0.1:${port}/api/canvases/${board.id}`, {
        headers: { "x-test-user": ana, origin: WEB },
      }).then(
        (r) => r.ok,
        () => false,
      );
      if (up) break;
      if (i > 120) throw new Error(`the server on ${port} did not start`);
      await sleep(500);
    }
  }

  type Msg = { type: string; [k: string]: unknown };
  const open = (port: number, who: string) =>
    new Promise<{ ws: WebSocket; got: Msg[] }>((resolve, reject) => {
      const got: Msg[] = [];
      const ws = new (WebSocket as unknown as new (u: string, o: unknown) => WebSocket)(
        `ws://127.0.0.1:${port}/api/canvases/${board.id}/live`,
        { headers: { "x-test-user": who, origin: WEB } },
      );
      sockets.push(ws);
      ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as Msg);
      ws.onopen = () => resolve({ ws, got });
      ws.onerror = () => reject(new Error(`could not open the socket on ${port}`));
    });
  const until = async (check: () => boolean, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return true;
      await sleep(100);
    }
    return false;
  };
  const one = await open(ports[0]!, ana);
  const two = await open(ports[1]!, bo);

  await report.check(
    "each person sees the other, though they are on different processes",
    async () => {
      const saw = await until(
        () =>
          one.got.some((m) => m.type === "presence" && (m.people as unknown[]).length === 2) &&
          two.got.some((m) => m.type === "presence" && (m.people as unknown[]).length === 2),
      );
      if (!saw) throw new Error("presence does not cross the processes");
      return "both sockets list two people";
    },
  );

  await report.check(
    "a change made on one process reaches the socket on the other, with the same sequence number",
    async () => {
      const id = uuidv7();
      one.ws.send(
        JSON.stringify({
          type: "node.put",
          node: {
            id,
            kind: "note",
            refId: null,
            x: 10,
            y: 20,
            w: 260,
            h: 170,
            z: 0,
            parentId: null,
            data: { text: "from process one" },
          },
        }),
      );
      const arrived = await until(() =>
        two.got.some((m) => m.type === "change" && JSON.stringify(m).includes("from process one")),
      );
      if (!arrived) throw new Error("the change did not reach the other process");
      const seqs = [one, two].map(
        (s) =>
          (
            s.got.find(
              (m) => m.type === "change" && JSON.stringify(m).includes("from process one"),
            ) as Msg
          ).seq,
      );
      if (seqs[0] !== seqs[1]) throw new Error(`different sequence numbers: ${seqs.join(" and ")}`);
      return `seq ${seqs[0]} on both`;
    },
  );

  await report.check(
    "and the other way round, and a drag in progress is relayed without being saved",
    async () => {
      const id = uuidv7();
      two.ws.send(
        JSON.stringify({
          type: "node.put",
          node: {
            id,
            kind: "note",
            refId: null,
            x: 0,
            y: 0,
            w: 260,
            h: 170,
            z: 0,
            parentId: null,
            data: { text: "from process two" },
          },
        }),
      );
      if (
        !(await until(() =>
          one.got.some(
            (m) => m.type === "change" && JSON.stringify(m).includes("from process two"),
          ),
        ))
      )
        throw new Error("the change did not reach the first process");
      two.ws.send(
        JSON.stringify({ type: "node.move", moves: [{ id, x: 300, y: 300 }], final: false }),
      );
      if (!(await until(() => one.got.some((m) => m.type === "drag"))))
        throw new Error("the drag was not relayed");
      const saved = await tenant.run(workspaceId, () => seeding.snapshot(owner, board.id));
      const node = saved.nodes.find((n) => n.id === id);
      if (!node || node.x !== 0) throw new Error(`the drag was saved (x = ${node?.x})`);
      return "the drag showed on the other process; the saved place is still (0, 0)";
    },
  );

  await report.check(
    "a change too large for one NOTIFY becomes a reload on the other process, and the board is read again",
    async () => {
      const before = two.got.filter((m) => m.type === "reload").length;
      one.ws.send(
        JSON.stringify({
          type: "node.put",
          node: {
            id: uuidv7(),
            kind: "note",
            refId: null,
            x: 40,
            y: 40,
            w: 260,
            h: 170,
            z: 0,
            parentId: null,
            data: { text: "x".repeat(20_000) },
          },
        }),
      );
      if (!(await until(() => two.got.filter((m) => m.type === "reload").length > before)))
        throw new Error("no reload reached the other process");
      return "reload received";
    },
  );
} catch (e) {
  report.fail("run", e instanceof Error ? e.message : String(e));
} finally {
  for (const ws of sockets) ws.close();
  for (const c of children) c.kill();
  await sleep(300);
  await stop();
}
process.exit(report.finish("two bun processes and the embedded Postgres runtime"));

import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createArtifactStore, type Artifact } from "./store";
import { expectPage } from "../../test-support/expect-page";
import { createTestSettings } from "../settings/testing";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`art-a-${uuidv7()}`, `art-b-${uuidv7()}`];

suite("artifacts against compose postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    async () => ({ isAdmin: false }),
  );
  const settings = createTestSettings();
  let root: string;
  let artifacts: ReturnType<typeof createArtifactStore>;
  let app: ReturnType<typeof createApp>;
  const call = (as: string, method: string, path: string, headers: Record<string, string> = {}) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { "x-test-user": as, origin: "http://web.test", ...headers },
      }),
    );
  const actor = (userId: string) => ({ userId }) as never;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "artifacts-it-"));
    artifacts = createArtifactStore(db, root, settings.service);
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      artifacts: { access, artifacts },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id,
        email: `${id}@t.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db
      .insert(membership)
      .values(
        ids.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
    await rm(root, { recursive: true, force: true });
  });

  const publish = (as: string, content: string, fileName: string, title = "Report") =>
    artifacts.publish(actor(as), { title, fileName, source: { content } });

  test("a published file is listed without content, for its owner only", async () => {
    const row = await publish(ids[0]!, "<h1>Q4</h1>", "q4.html", "Q4 report");
    expect(row).toMatchObject({
      title: "Q4 report",
      kind: "html",
      mimeType: "text/html",
      size: 11,
    });
    const mine = (await (await call(ids[0]!, "GET", "/api/artifacts")).json()) as {
      items: Artifact[];
    };
    expect(mine.items.map((a) => a.title)).toEqual(["Q4 report"]);
    expect(JSON.stringify(mine)).not.toContain("<h1>");
    const theirs = (await (await call(ids[1]!, "GET", "/api/artifacts")).json()) as {
      items: Artifact[];
    };
    expect(theirs.items).toEqual([]);
  });
  test("html is served sandboxed with scripts allowed, other kinds run nothing", async () => {
    const html = await publish(ids[0]!, "<script>1</script>", "a.html", "Page");
    const res = await call(ids[0]!, "GET", `/api/artifacts/${html.id}/content`);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp.startsWith("sandbox allow-scripts allow-popups; ")).toBe(true); // no forms, no same-origin
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("img-src data: blob:");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const csv = await publish(ids[0]!, "a,b\n1,2", "t.csv", "Table");
    const res2 = await call(ids[0]!, "GET", `/api/artifacts/${csv.id}/content`);
    expect(res2.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res2.headers.get("content-disposition")).toStartWith("attachment");
  });
  test("byte ranges answer 206 so media can seek", async () => {
    const row = await publish(ids[0]!, "0123456789", "n.txt", "Digits");
    const res = await call(ids[0]!, "GET", `/api/artifacts/${row.id}/content`, {
      range: "bytes=2-5",
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await res.text()).toBe("2345");
    const bad = await call(ids[0]!, "GET", `/api/artifacts/${row.id}/content`, {
      range: "bytes=50-60",
    });
    expect(bad.status).toBe(416);
  });
  test("another user gets 404 for metadata, content and delete", async () => {
    const row = await publish(ids[0]!, "private", "p.txt", "Private");
    for (const [method, path] of [
      ["GET", `/api/artifacts/${row.id}`],
      ["GET", `/api/artifacts/${row.id}/content`],
      ["DELETE", `/api/artifacts/${row.id}`],
    ] as const)
      expect((await call(ids[1]!, method, path)).status).toBe(404);
  });
  test("delete removes the row and keeps shared bytes while another row uses them", async () => {
    const a = await publish(ids[0]!, "same bytes", "a.txt", "A");
    const b = await publish(ids[0]!, "same bytes", "b.txt", "B");
    expect((await call(ids[0]!, "DELETE", `/api/artifacts/${a.id}`)).status).toBe(200);
    expect((await call(ids[0]!, "GET", `/api/artifacts/${a.id}`)).status).toBe(404);
    expect(await (await call(ids[0]!, "GET", `/api/artifacts/${b.id}/content`)).text()).toBe(
      "same bytes",
    );
  });
  test("a pinned artifact lists first and unpinning puts it back", async () => {
    const older = await publish(ids[1]!, "one", "1.txt", "Older");
    await publish(ids[1]!, "two", "2.txt", "Newer");
    const titles = async (qs = "") =>
      (
        (await (await call(ids[1]!, "GET", `/api/artifacts${qs}`)).json()) as {
          items: Artifact[];
        }
      ).items.map((x) => x.title);
    expect((await titles()).slice(0, 2)).toEqual(["Newer", "Older"]);
    const patch = (pinned: boolean) =>
      app.handle(
        new Request(`http://localhost/api/artifacts/${older.id}`, {
          method: "PATCH",
          headers: {
            "x-test-user": ids[1]!,
            origin: "http://web.test",
            "content-type": "application/json",
          },
          body: JSON.stringify({ pinned }),
        }),
      );
    expect((await patch(true)).status).toBe(200);
    expect((await titles()).slice(0, 2)).toEqual(["Older", "Newer"]);
    await patch(false);
    expect((await titles()).slice(0, 2)).toEqual(["Newer", "Older"]);
  });
  test("the largest sort puts the biggest file first", async () => {
    await publish(ids[1]!, "x".repeat(5000), "big.txt", "Big one");
    const res = (await (await call(ids[1]!, "GET", "/api/artifacts?sort=largest")).json()) as {
      items: Artifact[];
    };
    expect(res.items[0]!.title).toBe("Big one");
  });
  test("the list pages in every order, and one file's versions stay together across pages", async () => {
    const [, who] = ids as [string, string];
    const get = (path: string) => call(who, "GET", path);
    const v1 = await publish(who, "v1", "d.txt", "Daily");
    await publish(who, "other", "o.txt", "Weekly");
    const v2 = await publish(who, "version 2", "d.txt", " daily ");
    const v3 = await publish(who, "v3!", "d.txt", "DAILY");
    // Pins are part of every order but `pins=mixed`: one old version leads its file while it is pinned.
    await artifacts.setPinned(actor(who), v1.id, true);
    const all = await artifacts.list(actor(who));
    for (const sort of ["recent", "oldest", "largest"] as const) {
      const rows = await expectPage<Artifact>(get, `/api/artifacts?sort=${sort}`);
      expect(rows.map((a) => a.id)).toEqual(
        (await artifacts.list(actor(who), { sort })).map((a) => a.id),
      );
      const heads = await expectPage<Artifact & { olderCount: number }>(
        get,
        `/api/artifacts?view=latest&sort=${sort}`,
      );
      expect(heads).toHaveLength(new Set(all.map((a) => a.title.trim().toLowerCase())).size);
      // The first row of a file in list order leads it.
      const daily = heads.find((a) => a.title.trim().toLowerCase() === "daily")!;
      expect(daily.id).toBe(v1.id);
      expect(daily.olderCount).toBe(2);
      expect(heads.map((a) => a.id)).toEqual(
        rows
          .filter((a, i) => {
            const file = a.title.trim().toLowerCase();
            return rows.findIndex((b) => b.title.trim().toLowerCase() === file) === i;
          })
          .map((a) => a.id),
      );
    }
    const older = await expectPage<Artifact>(get, `/api/artifacts?versionsOf=${v1.id}`);
    expect(older.map((a) => a.id)).toEqual([v3.id, v2.id]);
    const mixed = await expectPage<Artifact>(get, "/api/artifacts?pins=mixed");
    expect(mixed[0]!.id).toBe(v3.id);
    expect((await call(ids[0]!, "GET", `/api/artifacts?versionsOf=${v1.id}`)).status).toBe(404);
    await artifacts.setPinned(actor(who), v1.id, false);
  });
  test("a publish over the quota is refused and keeps nothing; usage counts shared bytes once", async () => {
    const before = (
      (await (await call(ids[0]!, "GET", "/api/artifacts/usage")).json()) as { used: number }
    ).used;
    await settings.set("artifactsQuota", before + 100);
    try {
      await publish(ids[0]!, "y".repeat(50), "ok.txt", "Fits");
      await publish(ids[0]!, "y".repeat(50), "again.txt", "Same bytes again");
      const used = (
        (await (await call(ids[0]!, "GET", "/api/artifacts/usage")).json()) as { used: number }
      ).used;
      expect(used).toBe(before + 50);
      await expect(publish(ids[0]!, "z".repeat(200), "big.txt", "Too big")).rejects.toMatchObject({
        code: "QUOTA",
      });
    } finally {
      await settings.unset("artifactsQuota");
    }
  });
  const upload = (as: string, query: string, body: string, type = "video/mp4") =>
    app.handle(
      new Request(`http://localhost/api/artifacts?${query}`, {
        method: "POST",
        headers: { "x-test-user": as, origin: "http://web.test", "content-type": type },
        body,
      }),
    );
  test("a person can upload a file: it is stored, classified and listed for them only", async () => {
    const res = await upload(
      ids[0]!,
      "fileName=clip.mp4&title=Launch%20clip",
      "not really a video",
    );
    expect(res.status).toBe(201);
    const { artifact } = (await res.json()) as { artifact: Artifact };
    expect(artifact).toMatchObject({
      title: "Launch clip",
      fileName: "clip.mp4",
      kind: "video",
      mimeType: "video/mp4",
      size: 18,
    });
    expect((await call(ids[0]!, "GET", `/api/artifacts/${artifact.id}`)).status).toBe(200);
    expect((await call(ids[1]!, "GET", `/api/artifacts/${artifact.id}`)).status).toBe(404);
    const content = await call(ids[0]!, "GET", `/api/artifacts/${artifact.id}/content`);
    expect(await content.text()).toBe("not really a video");
  });
  test("an upload with no title takes the file name, and an empty or unnamed one is refused", async () => {
    const res = await upload(ids[0]!, "fileName=cover.png", "png bytes", "image/png");
    expect(((await res.json()) as { artifact: Artifact }).artifact).toMatchObject({
      title: "cover",
      kind: "image",
    });
    expect((await upload(ids[0]!, "fileName=empty.mp4", "")).status).toBe(400);
    expect((await upload(ids[0]!, "title=No%20name", "bytes")).status).toBe(400);
  });
  test("an upload needs a trusted origin and a signed-in person", async () => {
    const bad = await app.handle(
      new Request("http://localhost/api/artifacts?fileName=a.mp4", {
        method: "POST",
        headers: { "x-test-user": ids[0]!, origin: "http://evil.test" },
        body: "x",
      }),
    );
    expect(bad.status).toBe(403);
    const anon = await app.handle(
      new Request("http://localhost/api/artifacts?fileName=a.mp4", {
        method: "POST",
        headers: { origin: "http://web.test" },
        body: "x",
      }),
    );
    expect(anon.status).toBe(401);
  });
  test("an upload over the quota is refused with its own code and keeps nothing", async () => {
    const used = (
      (await (await call(ids[0]!, "GET", "/api/artifacts/usage")).json()) as { used: number }
    ).used;
    await settings.set("artifactsQuota", used + 10);
    try {
      const res = await upload(ids[0]!, "fileName=big.mp4", "b".repeat(500));
      expect(res.status).toBe(413);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("QUOTA");
      expect(
        (
          (await (await call(ids[0]!, "GET", "/api/artifacts/usage")).json()) as {
            used: number;
          }
        ).used,
      ).toBe(used);
    } finally {
      await settings.unset("artifactsQuota");
    }
  });
  test("the quota is the setting: lowering and raising it changes the next publish, with no restart", async () => {
    const usage = async () =>
      (await (await call(ids[0]!, "GET", "/api/artifacts/usage")).json()) as {
        used: number;
        quota: number;
      };
    const { used } = await usage();
    try {
      await settings.set("artifactsQuota", used + 10);
      expect((await usage()).quota).toBe(used + 10);
      await expect(publish(ids[0]!, "q".repeat(40), "q1.txt", "Q1")).rejects.toMatchObject({
        code: "QUOTA",
      });
      await settings.set("artifactsQuota", used + 1000);
      expect((await usage()).quota).toBe(used + 1000);
      await publish(ids[0]!, "q".repeat(40), "q1.txt", "Q1");
      // Lowered below what the person already keeps: nothing is deleted, the next new file is refused.
      await settings.set("artifactsQuota", 1);
      expect((await usage()).used).toBeGreaterThan(1);
      await expect(publish(ids[0]!, "r".repeat(8), "r1.txt", "R1")).rejects.toMatchObject({
        code: "QUOTA",
      });
      await settings.unset("artifactsQuota");
      expect((await usage()).quota).toBe(5 * 1024 ** 3); // the registry default
      await publish(ids[0]!, "r".repeat(8), "r1.txt", "R1");
    } finally {
      await settings.unset("artifactsQuota");
    }
  });
  test("the old variable ZETTA_ARTIFACTS_QUOTA has no effect", async () => {
    const was = process.env.ZETTA_ARTIFACTS_QUOTA;
    try {
      process.env.ZETTA_ARTIFACTS_QUOTA = "1";
      const usage = async () =>
        (await (await call(ids[0]!, "GET", "/api/artifacts/usage")).json()) as { quota: number };
      expect((await usage()).quota).toBe(5 * 1024 ** 3); // nothing stored: the default
      await settings.set("artifactsQuota", 123456789);
      process.env.ZETTA_ARTIFACTS_QUOTA = "2";
      expect((await usage()).quota).toBe(123456789);
    } finally {
      await settings.unset("artifactsQuota");
      if (was === undefined) delete process.env.ZETTA_ARTIFACTS_QUOTA;
      else process.env.ZETTA_ARTIFACTS_QUOTA = was;
    }
  });
  test("a write needs a trusted origin", async () => {
    const row = await publish(ids[0]!, "x", "x.txt", "X");
    const res = await app.handle(
      new Request(`http://localhost/api/artifacts/${row.id}`, {
        method: "DELETE",
        headers: { "x-test-user": ids[0]!, origin: "http://evil.test" },
      }),
    );
    expect(res.status).toBe(403);
  });
});

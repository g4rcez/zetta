import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { strFromU8, unzipSync } from "fflate";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createTestSettings } from "../settings/testing";
import { ArtifactFileError, createArtifactStore, type Artifact } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`art-x-${uuidv7()}`, `art-y-${uuidv7()}`];
type Detail = { artifact: Artifact & { downloads: string[]; look: Record<string, string> | null } };

suite("artifact downloads and look against postgres", () => {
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
  let root: string;
  let artifacts: ReturnType<typeof createArtifactStore>;
  let app: ReturnType<typeof createApp>;
  const call = (as: string, path: string) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        headers: { "x-test-user": as, origin: "http://web.test" },
      }),
    );
  const actor = (userId: string) => ({ userId }) as never;
  const detail = async (as: string, id: string) =>
    (await (await call(as, `/api/artifacts/${id}`)).json()) as Detail;
  const [owner, other] = ids as [string, string];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "artifacts-export-it-"));
    artifacts = createArtifactStore(db, root, createTestSettings().service);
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

  test("a page offers a document and a PDF; its owner downloads them and nobody else can", async () => {
    const row = await artifacts.publish(actor(owner), {
      title: "Plan",
      source: { content: "<!doctype html><h1>The plan</h1><p>Step one</p>" },
    });
    expect(row.fileName).toBe("Plan.html");
    const mine = await detail(owner, row.id);
    expect(mine.artifact.downloads).toEqual(["docx", "pdf"]);
    expect(mine.artifact.look).toBeNull();

    const docx = await call(owner, `/api/artifacts/${row.id}/export/docx`);
    expect(docx.status).toBe(200);
    expect(docx.headers.get("content-type")).toContain("wordprocessingml.document");
    expect(docx.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''Plan.docx");
    expect(docx.headers.get("x-content-type-options")).toBe("nosniff");
    const parts = unzipSync(new Uint8Array(await docx.arrayBuffer()));
    expect(strFromU8(parts["word/document.xml"]!)).toContain(">The plan<");
    const pdf = await call(owner, `/api/artifacts/${row.id}/export/pdf`);
    expect(new TextDecoder().decode((await pdf.arrayBuffer()).slice(0, 5))).toBe("%PDF-");

    // Not a presentation, so no slides; and a format that does not exist is a bad request.
    expect((await call(owner, `/api/artifacts/${row.id}/export/pptx`)).status).toBe(404);
    expect((await call(owner, `/api/artifacts/${row.id}/export/exe`)).status).toBe(400);
    // Another person's private artifact: no metadata, no file in any format.
    expect((await call(other, `/api/artifacts/${row.id}`)).status).toBe(404);
    for (const format of ["docx", "pptx", "pdf"])
      expect((await call(other, `/api/artifacts/${row.id}/export/${format}`)).status).toBe(404);
    expect((await call("", `/api/artifacts/${row.id}/export/docx`)).status).toBe(401);
  });

  test("a kind with nothing to convert offers no format and refuses one asked by hand", async () => {
    const csv = await artifacts.publish(actor(owner), {
      title: "Numbers",
      fileName: "n.csv",
      source: { content: "a,b\n1,2" },
    });
    expect((await detail(owner, csv.id)).artifact.downloads).toEqual([]);
    for (const format of ["docx", "pptx", "pdf"])
      expect((await call(owner, `/api/artifacts/${csv.id}/export/${format}`)).status).toBe(404);
  });

  test("a presentation offers slides", async () => {
    const deck = await artifacts.publish(actor(owner), {
      title: "Deck",
      source: {
        content: "<html><section><h1>One</h1></section><section><h1>Two</h1></section></html>",
      },
    });
    expect((await detail(owner, deck.id)).artifact.downloads).toEqual(["docx", "pptx", "pdf"]);
    const res = await call(owner, `/api/artifacts/${deck.id}/export/pptx`);
    expect(res.status).toBe(200);
    const parts = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(strFromU8(parts["ppt/slides/slide2.xml"]!)).toContain("<a:t>Two</a:t>");
  });

  test("a look is a new version; later versions, the preview and the downloads keep it", async () => {
    const first = await artifacts.publish(actor(owner), {
      title: "Weekly report",
      source: { content: "<!doctype html><html><head></head><body><h1>Week 1</h1></body></html>" },
    });
    const styled = await artifacts.restyle(actor(owner), {
      title: " weekly REPORT ",
      look: { heading: "#1E3A5F", headingFont: "georgia" as never },
    });
    expect(styled.id).not.toBe(first.id);
    expect(styled).toMatchObject({
      title: "Weekly report",
      fileName: first.fileName,
      kind: "html",
    });
    expect((await detail(owner, styled.id)).artifact.look).toEqual({
      heading: "#1e3a5f",
      headingFont: "Georgia",
    });
    // The first version is untouched.
    expect((await detail(owner, first.id)).artifact.look).toBeNull();
    const preview = await (await call(owner, `/api/artifacts/${styled.id}/content`)).text();
    expect(preview).toContain('<style id="zetta-look">');
    expect(preview).toContain("color:#1e3a5f");
    expect(await (await call(owner, `/api/artifacts/${first.id}/content`)).text()).not.toContain(
      "zetta-look",
    );

    // One more field is added to the look; the next version of the file, published without a look, keeps both.
    await artifacts.restyle(actor(owner), { title: "Weekly report", look: { accent: "#b45309" } });
    const next = await artifacts.publish(actor(owner), {
      title: "Weekly report",
      source: { content: "<!doctype html><html><head></head><body><h1>Week 2</h1></body></html>" },
    });
    expect(next.fileName).toBe("Weekly report.html");
    expect((await detail(owner, next.id)).artifact.look).toEqual({
      heading: "#1e3a5f",
      headingFont: "Georgia",
      accent: "#b45309",
    });
    const docx = await call(owner, `/api/artifacts/${next.id}/export/docx`);
    const parts = unzipSync(new Uint8Array(await docx.arrayBuffer()));
    expect(strFromU8(parts["word/styles.xml"]!)).toContain('<w:color w:val="1E3A5F"/>');
    expect(strFromU8(parts["word/styles.xml"]!)).toContain('w:ascii="Georgia"');
    expect(strFromU8(parts["word/document.xml"]!)).toContain(">Week 2<");

    // The versions are still one file in the list.
    const versions = (await (await call(owner, `/api/artifacts?versionsOf=${next.id}`)).json()) as {
      items: Artifact[];
    };
    expect(versions.items).toHaveLength(3);

    // "default" goes back to the Zetta look, and another person's same title is not touched by any of this.
    const plain = await artifacts.restyle(actor(owner), {
      title: "Weekly report",
      look: "default",
    });
    expect((await detail(owner, plain.id)).artifact.look).toBeNull();
    await expect(
      artifacts.restyle(actor(other), { title: "Weekly report", look: { heading: "#000000" } }),
    ).rejects.toBeInstanceOf(ArtifactFileError);
  });

  test("only a page or Markdown file takes a look", async () => {
    await artifacts.publish(actor(owner), {
      title: "Raw",
      fileName: "raw.json",
      look: { heading: "#112233" },
      source: { content: '{"a":1}' },
    });
    const [row] = await artifacts.list(actor(owner), { q: "Raw" });
    expect(await (await call(owner, `/api/artifacts/${row!.id}/content`)).text()).toBe('{"a":1}');
    await expect(
      artifacts.restyle(actor(owner), { title: "Raw", look: { heading: "#112233" } }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const md = await artifacts.publish(actor(owner), {
      title: "Notes",
      look: { bodyFont: "Georgia" },
      source: { content: "# Notes\n\ntext" },
    });
    expect(md.kind).toBe("markdown");
    expect((await detail(owner, md.id)).artifact.look).toEqual({ bodyFont: "Georgia" });
  });
});

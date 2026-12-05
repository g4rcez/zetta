// Voice, mail, WhatsApp and phone settings belong to a workspace; network mode and the rest stay the server's. One workspace must never
// read, keep or overwrite another's.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { DEFAULT_WAHA_URL } from "@zetta/core/waha";
import { createDb, tenant } from "@zetta/db";
import { asc } from "@zetta/db/query";
import { workspace } from "@zetta/db/schema/workspaces";

import { dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createInstallationService, InvalidInstallationError } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("settings of each workspace", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const login = createDb(config, { wall: "off" });
  const service = createInstallationService(db);
  const [B, C] = [uuidv7(), uuidv7()];
  let first: string;
  const as = <T>(id: string, work: () => Promise<T>) => tenant.run(id, work);

  beforeAll(async () => {
    const tag = uuidv7().slice(-10);
    await login.insert(workspace).values([
      { id: B, slug: `svc-b-${tag}`, name: "B" },
      { id: C, slug: `svc-c-${tag}`, name: "C" },
    ]);
    const [row] = await login
      .select({ id: workspace.id })
      .from(workspace)
      .orderBy(asc(workspace.createdAt), asc(workspace.id))
      .limit(1);
    first = row!.id;
  });
  afterAll(async () => {
    await dropTestWorkspaces(login, [B, C]);
    await db.$client.end();
    await login.$client.end();
  });

  test("a workspace with nothing set gets the free local choices and no account", async () => {
    const c = await as(C, () => service.load());
    expect(c).toMatchObject({
      transcribeProvider: "local",
      transcribeConnectionId: null,
      speechProvider: "browser",
      mailProvider: "off",
      phoneProvider: "off",
      phoneTwilio: "off",
      wahaUrl: "",
      wahaConnectionId: null,
    });
  });

  test("the first workspace without a row of its own still has the built-in WhatsApp server", async () => {
    await login.$client.query("delete from zetta.workspace_services where workspace_id = $1", [
      first,
    ]);
    expect((await as(first, () => service.load())).wahaUrl).toBe(DEFAULT_WAHA_URL);
  });

  test("each saves its own, and neither reads the other's", async () => {
    const keyB = uuidv7();
    await as(B, () =>
      service.update({
        mailProvider: "resend",
        mailDomain: "b.example.invalid",
        mailConnectionId: keyB,
        wahaUrl: "https://waha.b.example.invalid",
      }),
    );
    await as(C, () => service.update({ speechProvider: "off", phoneMaxNumbers: 2 }));
    const [b, c] = [await as(B, () => service.load()), await as(C, () => service.load())];
    expect(b).toMatchObject({
      mailDomain: "b.example.invalid",
      mailConnectionId: keyB,
      speechProvider: "browser",
      phoneMaxNumbers: 5,
      wahaUrl: "https://waha.b.example.invalid",
    });
    expect(c).toMatchObject({
      mailProvider: "off",
      mailDomain: "",
      mailConnectionId: null,
      speechProvider: "off",
      phoneMaxNumbers: 2,
      wahaUrl: "",
    });
  });

  test("what is the server's is the same for all, and a workspace's save does not touch it", async () => {
    const before = await service.load();
    await as(first, () => service.update({ updateCheck: "off", transcribeModel: "" }));
    await as(B, () => service.update({ phoneMaxNumbers: 7 }));
    expect((await as(C, () => service.load())).updateCheck).toBe("off");
    await as(first, () => service.update({ updateCheck: before.updateCheck }));
  });

  test("which local model runs is the server's, whatever workspace chose local", async () => {
    await as(first, () =>
      service.update({ transcribeProvider: "local", transcribeModel: "Xenova/whisper-base" }),
    );
    expect((await as(C, () => service.load())).transcribeModel).toBe("Xenova/whisper-base");
    await as(first, () => service.update({ transcribeModel: "" }));
    expect((await as(C, () => service.load())).transcribeModel).toBe("");
  });

  test("a mail domain, a phone application and a Twilio account belong to one workspace", async () => {
    await as(B, () => service.update({ mailProvider: "resend", mailDomain: "b.example.invalid" }));
    await expect(
      as(C, () => service.update({ mailProvider: "resend", mailDomain: "B.example.invalid" })),
    ).rejects.toBeInstanceOf(InvalidInstallationError);
    expect((await as(C, () => service.load())).mailProvider).toBe("off");
    await as(B, () => service.update({ phoneApplicationId: "app-shared" }));
    await expect(as(C, () => service.update({ phoneApplicationId: "app-shared" }))).rejects.toThrow(
      /another workspace/,
    );
  });

  test("the WhatsApp address is http or https with no user or password in it, trimmed", async () => {
    const saved = await as(C, () =>
      service.update({ wahaUrl: " http://waha.c.example.invalid:3000/ " }),
    );
    expect(saved.wahaUrl).toBe("http://waha.c.example.invalid:3000");
    for (const bad of ["ftp://x.example.invalid", "http://user:pw@x.example.invalid", "not a url"])
      await expect(as(C, () => service.update({ wahaUrl: bad }))).rejects.toBeInstanceOf(
        InvalidInstallationError,
      );
    await as(C, () => service.update({ wahaUrl: "" }));
  });

  test("work that stands in no workspace saves nothing of a workspace", async () => {
    await expect(
      tenant.open(async () => {
        tenant.claimNowhere();
        await service.update({ phoneMaxNumbers: 1 });
      }),
    ).rejects.toThrow();
  });
});

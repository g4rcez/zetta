// Bot addresses of several workspaces on one server: each has its own provider account, inbox and cursor. A pass reads its own
// workspace's inbox into its own mailboxes, and trouble with one account does not hold the others back.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { mailbox, mailboxMessage } from "@zetta/db/schema/mail";
import { workspaceServices } from "@zetta/db/schema/workspace-services";
import { workspace } from "@zetta/db/schema/workspaces";
import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createMessageStore } from "./messages";
import { createMailPoller } from "./poller";
import { createFakeProvider } from "./providers/fake";
import { createMailboxStore } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("bot mail across workspaces", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const owner = createDb(config, { wall: "off" });
  const tag = uuidv7().slice(-8);
  const users = [`mailws-a-${tag}`, `mailws-b-${tag}`] as const;
  const spaces = [uuidv7(), uuidv7()] as const;
  const domains = [`a-${tag}.example.invalid`, `b-${tag}.example.invalid`] as const;
  const providers = [createFakeProvider(), createFakeProvider()] as const;
  const boxes: string[] = [];
  const at = (workspaceId: string) => spaces.indexOf(workspaceId as (typeof spaces)[number]);
  const reader = {
    enabled: async () => ({ on: true, domain: domains[at(tenant.current()!)]! }),
    provider: async () => providers[at(tenant.current()!)],
  };
  const poller = createMailPoller({
    db,
    store: createMailboxStore(db),
    messages: createMessageStore(db),
    reader,
    log: () => {},
  });
  const tick = (i: 0 | 1) => tenant.run(spaces[i], () => poller.tick());
  const cursors = async () => {
    const rows = await owner
      .select({ id: workspaceServices.workspaceId, cursor: workspaceServices.mailCursor })
      .from(workspaceServices);
    return spaces.map((id) => rows.find((r) => r.id === id)?.cursor ?? null);
  };
  const stored = async () =>
    (await owner.select({ mailboxId: mailboxMessage.mailboxId }).from(mailboxMessage))
      .map((m) => boxes.indexOf(m.mailboxId))
      .filter((i) => i >= 0)
      .sort();

  beforeAll(async () => {
    const now = new Date();
    await owner.insert(user).values(
      users.map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await owner
      .insert(workspace)
      .values(spaces.map((id, i) => ({ id, slug: `mailws-${i}-${tag}`, name: `Mail ${i}` })));
    for (const [i, workspaceId] of spaces.entries())
      await tenant.run(workspaceId, async () => {
        await db
          .insert(workspaceServices)
          .values({ mailProvider: "resend", mailDomain: domains[i]! });
        const [b] = await db
          .insert(bot)
          .values({
            ownerUserId: users[i]!,
            kind: "specialist",
            visibility: "private",
            name: "Helper",
            slug: `helper-${i}-${tag}`,
            onboarded: true,
          })
          .returning({ id: bot.id });
        const [box] = await db
          .insert(mailbox)
          .values({
            ownerUserId: users[i]!,
            botId: b!.id,
            kind: "provisioned",
            address: `bot@${domains[i]}`,
          })
          .returning({ id: mailbox.id });
        boxes.push(box!.id);
      });
  });

  afterAll(async () => {
    await dropTestWorkspaces(owner, [...spaces]);
    await cleanupTestUsers(owner, [...users]);
    await db.$client.end();
    await owner.$client.end();
  });

  const mail = (i: 0 | 1, to: string) =>
    providers[i].receive({ to: [to], from: "ana@example.invalid", subject: "Hi", text: "Hello" });

  test("each pass reads its own inbox into its own mailboxes and keeps its own place", async () => {
    mail(0, `bot@${domains[0]}`);
    mail(1, `bot@${domains[1]}`);
    expect(await tick(0)).toMatchObject({ status: "ran" });
    expect(await stored()).toEqual([0]);
    expect((await cursors()).map(Boolean)).toEqual([true, false]);
    expect(await tick(1)).toMatchObject({ status: "ran" });
    expect(await stored()).toEqual([0, 1]);
    expect((await cursors()).map(Boolean)).toEqual([true, true]);
  });

  test("mail for another workspace's address arriving here is nobody's", async () => {
    mail(0, `bot@${domains[1]}`);
    const before = await stored();
    await tick(0);
    expect(await stored()).toEqual(before);
  });

  test("a failing account backs off alone", async () => {
    providers[0].failNext = "poll";
    expect(await tick(0)).toMatchObject({ status: "failed" });
    expect(await tick(0)).toMatchObject({ status: "backoff" });
    mail(1, `bot@${domains[1]}`);
    expect(await tick(1)).toMatchObject({ status: "ran" });
    expect(await stored()).toEqual([0, 1, 1]);
  });
});

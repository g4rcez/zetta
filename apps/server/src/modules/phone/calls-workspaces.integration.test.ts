// One webhook address, many workspaces with their own accounts. The numbers an event names only choose whose key it is checked with:
// nothing is trusted until a signature holds, and a workspace's key speaks for nobody else's numbers.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { workspace } from "@zetta/db/schema/workspaces";

import { dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createPhoneCalls } from "./calls";
import { createOutboundFacts } from "./outbound-facts";
import { startFakeTelnyx } from "./fake";
import { createTelnyxProvider } from "./telnyx";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("incoming calls of several workspaces", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const login = createDb(config, { wall: "off" });
  const [A, B] = [uuidv7(), uuidv7()];
  const tail = () => String(Math.floor(Math.random() * 9_000_000) + 1_000_000);
  const [numberA, numberB] = [`+1555${tail()}`, `+1555${tail()}`];
  const stranger = `+1555${tail()}`;
  // One a phone company could really have issued, for the checks made before a call is placed.
  const realB = `+1650253${tail().slice(-4)}`;
  const fakes = { a: startFakeTelnyx(), b: startFakeTelnyx(), operator: startFakeTelnyx() };
  const provider = (f: (typeof fakes)["a"]) =>
    createTelnyxProvider({
      apiKey: f.apiKey,
      publicKey: f.publicKey,
      connectionRef: f.connectionRef,
      baseUrl: f.baseUrl,
    });
  const providers = { [A]: provider(fakes.a), [B]: provider(fakes.b) };
  const operator = provider(fakes.operator);
  const asked: (string | undefined)[] = [];
  const seen = new Set<string>();
  const calls = createPhoneCalls({
    db,
    phone: { checkPin: async () => "none", optOutCaller: async () => undefined },
    reader: {
      provider: async () => {
        asked.push(tenant.current());
        return providers[tenant.current() ?? ""] ?? operator;
      },
      settings: async () => ({}) as never,
    },
    replay: {
      claim: async (id) => !seen.has(id) && Boolean(seen.add(id)),
      release: async (id) => void seen.delete(id),
    },
    chat: {} as never,
    lookup: async () => null,
    transcriber: { transcribe: async () => "" },
    synthesizer: {} as never,
  });

  /** A hangup of a call nobody holds: accepted when its signature holds, and nothing more happens. */
  const send = async (signer: (typeof fakes)["a"], to: string, from: string, source?: string) => {
    const w = signer.webhook("call.hangup", { call_control_id: `v3:${uuidv7()}`, to, from });
    asked.length = 0;
    return (await calls.webhook(w.body, new Headers(w.headers), source ? { source } : {})).status;
  };

  beforeAll(async () => {
    const tag = uuidv7().slice(-10);
    await login.insert(workspace).values([
      { id: A, slug: `calls-a-${tag}`, name: "A" },
      { id: B, slug: `calls-b-${tag}`, name: "B" },
    ]);
    const client = await login.$client.connect();
    try {
      await client.query("set session_replication_role = replica");
      for (const [workspaceId, e164] of [
        [A, numberA],
        [B, numberB],
        [B, realB],
      ])
        await client.query(
          `insert into zetta.phone_number (id, workspace_id, owner_user_id, bot_id, status, e164, country, provider)
           values ($1, $2, $3, $4, 'active', $5, 'US', 'telnyx')`,
          [uuidv7(), workspaceId, `owner-${tag}`, uuidv7(), e164],
        );
      await client.query("set session_replication_role = origin");
    } finally {
      client.release();
    }
  });
  afterAll(async () => {
    for (const f of Object.values(fakes)) f.stop();
    await dropTestWorkspaces(login, [A, B]);
    await db.$client.end();
    await login.$client.end();
  });

  test("an event is checked with the account of the workspace that holds the number it names", async () => {
    expect(await send(fakes.b, numberB, stranger)).toBe(200);
    expect(asked).toEqual([B]);
    expect(await send(fakes.a, numberA, stranger)).toBe(200);
  });

  test("another workspace's key speaks for nobody else's number", async () => {
    expect(await send(fakes.a, numberB, stranger)).toBe(401);
    expect(await send(fakes.b, numberA, stranger)).toBe(401);
  });

  test("a call between two workspaces' bots: each side's events are its own account's", async () => {
    expect(await send(fakes.a, numberB, numberA)).toBe(200);
    expect(await send(fakes.b, numberB, numberA)).toBe(200);
  });

  test("a bot cannot be made to call a bot's number of another workspace", async () => {
    const facts = createOutboundFacts({
      db,
      reader: {
        provider: async () => undefined,
        settings: async () =>
          ({
            phoneCountries: "US",
            phoneMaxCallMinutes: 30,
            phoneDailyMinutesPerBot: 60,
            phoneDailyCallsPerBot: 20,
          }) as never,
      },
    });
    const read = await tenant.run(A, () =>
      facts.read({ userId: "nobody", botId: uuidv7(), to: realB }),
    );
    expect(read.block.reason).toBe("own_bot_number");
  });

  test("an event about no number held here is the operator's to check", async () => {
    expect(await send(fakes.operator, stranger, stranger)).toBe(200);
    expect(await send(fakes.a, stranger, stranger)).toBe(401);
  });

  test("a source that keeps failing is turned away, and nobody else is", async () => {
    for (let i = 0; i < 60; i++) await send(fakes.a, numberB, stranger, "203.0.113.9");
    expect(await send(fakes.b, numberB, stranger, "203.0.113.9")).toBe(429);
    expect(asked).toEqual([]);
    expect(await send(fakes.b, numberB, stranger, "198.51.100.4")).toBe(200);
  });
});

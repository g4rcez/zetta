// Which door a session came through (browser, the desktop app, a paired phone), stored when Better Auth creates the session. Against
// Postgres, so it also proves the `session_client_presence` migration applies. Run with ZETTA_TEST_DB=embedded.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAuth } from "@zetta/auth";
import { createDb } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { session, user } from "@zetta/db/schema/auth";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const email = `session-client-${crypto.randomUUID().slice(-12)}@example.invalid`;
const password = "synthetic-pass-1234";
const WEB = "https://web.example.test";
const APP = "views://mainview";

suite("the client a session came through, against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const env = {
    BETTER_AUTH_URL: "https://auth.example.test",
    BETTER_AUTH_SECRET: "synthetic-only-not-a-production-secret",
    CORS_ORIGIN: WEB,
  };
  // describe.skip still runs this body, and createAuth() queries the database in the background: build them in beforeAll.
  let plain: ReturnType<typeof createAuth>;
  let gated: ReturnType<typeof createAuth>;
  let userId: string;
  beforeAll(async () => {
    // The bare composition signs the person up (the invitation gate is not what is under test); the gated one is what the server runs.
    // One at a time: each instance registers the MCP resource row in the background when it starts, and two doing it together collide
    // on its unique identifier. Awaiting the context lets the first one finish.
    plain = createAuth(env, db);
    await plain.$context;
    gated = createAuth(env, db, [APP], { invitationSignupVerifier: async () => true });
    await gated.$context;
    const made = await plain.api.signUpEmail({ body: { name: "Door Test", email, password } });
    userId = made.user.id;
    // Sign-up opens a session of its own; only the ones this test makes are counted.
    await db.delete(session).where(eq(session.userId, userId));
  });
  afterAll(async () => {
    await db.delete(user).where(eq(user.email, email));
  });

  const clients = async () =>
    (await db.select({ client: session.client }).from(session).where(eq(session.userId, userId)))
      .map((r) => r.client)
      .sort();
  const signIn = (origin: string) =>
    gated.api.signInEmail({
      body: { email, password },
      headers: new Headers({ origin }),
      returnHeaders: true,
    });

  test("a sign-in from the web origin is a browser, from the desktop app's origin is the app", async () => {
    await signIn(WEB);
    await signIn(APP);
    expect(await clients()).toEqual(["browser", "desktop_app"]);
  });

  test("a redeemed pairing code is a paired phone, and the new columns start empty", async () => {
    const signedIn = await signIn(WEB);
    const cookie = new Headers({
      cookie: signedIn.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; "),
    });
    const { code } = (await gated.api.startPairPhone({ headers: cookie })) as { code: string };
    await gated.api.redeemPairPhone({ body: { code }, returnHeaders: true });
    const rows = await db.select().from(session).where(eq(session.userId, userId));
    expect(rows.map((r) => r.client).sort()).toEqual([
      "browser",
      "browser",
      "desktop_app",
      "paired_phone",
    ]);
    expect(rows.every((r) => r.lastActiveAt === null)).toBe(true);
  });

  test("a client cannot choose its own door through the sign-in body", async () => {
    // `input: false`: the field is not accepted from the request, and the hook decides from the request alone.
    const before = await clients();
    await gated.api.signInEmail({
      body: { email, password, client: "desktop_app" } as never,
      headers: new Headers({ origin: WEB }),
    });
    const after = await clients();
    expect(after.filter((c) => c === "desktop_app").length).toBe(
      before.filter((c) => c === "desktop_app").length,
    );
    expect(after.filter((c) => c === "browser").length).toBe(
      before.filter((c) => c === "browser").length + 1,
    );
  });
});

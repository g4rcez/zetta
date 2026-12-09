// What checking a session costs. Every API request does it, so each query here is paid on every call.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAuth } from "@zetta/auth";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb } from "@zetta/db";
import { cleanupTestUsers } from "./test-support/db-cleanup";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("the session lookup", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const origin = "http://localhost:3999";
  // Built in `beforeAll`: a skipped suite still runs this body, and `createAuth` queries the database.
  let auth: ReturnType<typeof createAuth>;
  const email = `session-cost-${uuidv7()}@example.invalid`;
  let cookie = "";
  let userId = "";

  beforeAll(async () => {
    auth = createAuth(
      {
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: "test-only-secret-0123456789-0123456789",
        CORS_ORIGIN: origin,
      },
      db,
    );
    const res = await auth.api.signUpEmail({
      body: { name: "Session cost", email, password: "synthetic-password-123456" },
      asResponse: true,
    });
    cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    userId = ((await res.json()) as { user: { id: string } }).user.id;
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [userId]);
    await db.$client.end();
  });

  test("reads the session and its person in one query and signs nothing", async () => {
    const seen: string[] = [];
    const pool = db.$client as unknown as { query: (...args: unknown[]) => unknown };
    const real = pool.query.bind(pool);
    pool.query = (...args: unknown[]) => {
      const q = args[0] as string | { text: string };
      seen.push(typeof q === "string" ? q : q.text);
      return real(...args);
    };
    try {
      const res = await auth.handler(
        new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }),
      );
      const body = (await res.json()) as { user?: { id: string } };
      expect(body.user?.id).toBe(userId);
      expect(res.headers.get("set-auth-jwt")).toBeNull();
      expect(seen.filter((q) => q.includes('"jwks"'))).toEqual([]);
      expect(seen.length).toBe(1);
    } finally {
      pool.query = real;
    }
  });
});

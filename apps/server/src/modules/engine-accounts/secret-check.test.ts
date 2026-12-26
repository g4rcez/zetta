import { expect, test } from "bun:test";

import type { LimitTarget } from "./limits";
import { secretHolds } from "./secret-check";

const target = (more: Partial<LimitTarget>): LimitTarget => ({
  id: "a1",
  engine: "claude-code",
  kind: "api_key",
  provider: "anthropic",
  state: "active",
  folder: "/nowhere",
  secret: async () => "sk-test-key",
  ...more,
});
const says =
  (status: number, body: unknown = {}) =>
  async () =>
    Response.json(body, { status });

test("a key the provider takes holds; one it refuses does not", async () => {
  const asked: { url: string; key: string | null }[] = [];
  const holds = await secretHolds(target({}), async (url, init) => {
    asked.push({ url, key: new Headers(init?.headers).get("x-api-key") });
    return Response.json({ data: [] });
  });
  expect(holds).toBe(true);
  expect(asked).toEqual([{ url: "https://api.anthropic.com/v1/models", key: "sk-test-key" }]);
  expect(await secretHolds(target({}), says(401))).toBe(false);
});

test("trouble at the provider, or no network, proves nothing about the key", async () => {
  expect(await secretHolds(target({}), says(500))).toBeUndefined();
  expect(await secretHolds(target({}), says(403))).toBeUndefined();
  expect(await secretHolds(target({}), says(429))).toBeUndefined();
  expect(
    await secretHolds(target({}), () => Promise.reject(new Error("no network"))),
  ).toBeUndefined();
});

test("Google says a key is wrong with a bad request, and another bad request says nothing", async () => {
  const google = target({ engine: "pi", provider: "google" });
  const wrong = { error: { details: [{ reason: "API_KEY_INVALID" }] } };
  expect(await secretHolds(google, says(400, wrong))).toBe(false);
  expect(await secretHolds(google, says(400, { error: {} }))).toBeUndefined();
});

test("a Claude token the provider refuses does not hold", async () => {
  const token = target({ kind: "token", provider: null });
  expect(await secretHolds(token, says(401))).toBe(false);
  expect(await secretHolds(token, says(529))).toBeUndefined();
  const usage = { five_hour: { utilization: 10, resets_at: "2026-12-26T10:00:00Z" } };
  expect(await secretHolds(token, says(200, usage))).toBe(true);
});

test("a provider that offers nothing to ask is not asked", async () => {
  let asked = 0;
  const holds = await secretHolds(target({ engine: "cursor", provider: "cursor" }), async () => {
    asked++;
    return Response.json({});
  });
  expect(holds).toBeUndefined();
  expect(asked).toBe(0);
});

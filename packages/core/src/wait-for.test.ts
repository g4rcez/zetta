import { describe, expect, test } from "bun:test";
import { waitFor } from "./wait-for";

describe("waitFor", () => {
  test("returns the value once the check turns truthy", async () => {
    let calls = 0;
    const value = await waitFor(() => (++calls >= 3 ? "ready" : ""), { intervalMs: 1 });
    expect(value).toBe("ready");
    expect(calls).toBe(3);
  });

  test("resolves on the first call when the condition already holds", async () => {
    const started = Date.now();
    expect(await waitFor(() => 42)).toBe(42);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("rejects with the message after the timeout", async () => {
    await expect(
      waitFor(() => false, { timeoutMs: 30, intervalMs: 1, message: "never happened" }),
    ).rejects.toThrow("never happened (after 30 ms)");
  });

  test("accepts an async check", async () => {
    let calls = 0;
    const value = await waitFor(async () => (++calls >= 2 ? { ok: true } : null), {
      intervalMs: 1,
    });
    expect(value).toEqual({ ok: true });
  });

  test("does not call the check again after it returned a value", async () => {
    let calls = 0;
    await waitFor(
      () => {
        calls++;
        return true;
      },
      { intervalMs: 1 },
    );
    await Bun.sleep(30); // fixed wait on purpose: asserts nothing happens
    expect(calls).toBe(1);
  });
});
